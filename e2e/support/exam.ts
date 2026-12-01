// A running DOMjudge examination with candidates who can actually submit (to the fake judge).
import { expectStatus, type Api } from './api';
import { minutesFromNow } from './data';
import { query } from './db';
import type { Account, Factory } from './factory';

export interface Candidate extends Account {
  passcode: string;
  // Examination-mode access token.
  token: string;
}

export interface SatExam {
  eventId: number;
  classroomId: number;
  teamId: number;
  // The contest address under /compete.
  contest: string;
  candidates: Candidate[];
}

export async function sitExam(api: Api, make: Factory, count = 1,
  overrides: Record<string, unknown> = {}, staff: Array<{ userId: number }> = []): Promise<SatExam> {
  const students: Account[] = [];
  for (let i = 0; i < count; i++) students.push(await make.user());
  const room = await make.classroom(...staff);
  const team = await make.team(room.classroomId, students);
  // A team account per candidate: the fake judge reads the team from the username.
  for (const [i, student] of students.entries()) {
    await make.judgeLogin(room.classroomId, student.userId, i + 1);
  }
  const { eventId } = await make.event(room.classroomId, {
    startsAt: minutesFromNow(-2), endsAt: minutesFromNow(60), teamIds: [team.groupId],
    problems: [{ label: 'A', title: 'Judge Sum', points: 40 }, { label: 'B', title: 'Judge Graph', points: 60 }],
    ...overrides,
  });
  expectStatus(await make.lifecycle(eventId, 'SCHEDULED'), 200);
  const codes = await api.post(`/admin/events/${eventId}/passwords/candidates`, { token: make.superToken });
  expectStatus(codes, 200);

  const candidates: Candidate[] = [];
  for (const student of students) {
    const passcode: string = codes.body.data.find((c: any) => c.userId === student.userId).code;
    const token = await make.sitting({ student, passcode });
    expectStatus(await api.post(`/exams/${eventId}/enter`, { token }), 200);
    candidates.push({ ...student, passcode, token });
  }
  const [{ external_id }] = query<{ external_id: string }>(
    `SELECT external_id FROM group_contests WHERE contest_id = :'e'`, { e: eventId });
  return {
    eventId, classroomId: room.classroomId, teamId: team.groupId,
    contest: `/compete/DOMJUDGE/${external_id}`, candidates,
  };
}

// Send a solution as a candidate; a source containing "WRONG" is judged wrong.
export async function submit(api: Api, exam: SatExam, candidate: Candidate, label: 'A' | 'B',
  source = 'int main() {}') {
  expectStatus(await api.post(`/exams/${exam.eventId}/monitor/heartbeat`, { token: candidate.token }), 200);
  return api.post(`${exam.contest}/submit`, {
    token: candidate.token, data: { index: label, languageId: 'cpp', source },
  });
}

// Reading the submissions brings the verdicts in from the judge.
export async function verdicts(api: Api, exam: SatExam, candidate: Candidate) {
  const reply = await api.get(`${exam.contest}/submissions`, { token: candidate.token });
  expectStatus(reply, 200);
  return reply.body.data as Array<{ id: string; index: string; verdict: string }>;
}
