import { expect } from '@playwright/test';
import { Api, expectStatus } from './api';
import { minutesFromNow, strongPassword, unique } from './data';
import { stackEnv } from './env';

export interface Account {
  userId: number;
  username: string;
  email: string;
  password: string;
}

export interface SignedIn extends Account {
  token: string;
}

export interface Classroom {
  classroomId: number;
  name: string;
  domjudgeUrl: string;
}

// Creates uniquely named test records through the API.
export class Factory {
  constructor(readonly api: Api, readonly superToken: string) {}

  async user(role: 'USER' | 'ADMIN' = 'USER'): Promise<Account> {
    const username = unique(role === 'ADMIN' ? 'adm' : 'stu');
    const account = { username, email: `${username}@e2e.test`, password: strongPassword() };
    const reply = await this.api.post('/admin/users', {
      token: this.superToken, data: { ...account, role },
    });
    expectStatus(reply, 201);
    return { ...account, userId: reply.body.data.userId };
  }

  async signedIn(role: 'USER' | 'ADMIN' = 'USER'): Promise<SignedIn> {
    const account = await this.user(role);
    return { ...account, token: await this.token(account) };
  }

  async token(account: Pick<Account, 'username' | 'password'>): Promise<string> {
    const reply = await this.api.login(account.username, account.password);
    expectStatus(reply, 200);
    return reply.body.data.accessToken;
  }

  judgeUrl() {
    return `${stackEnv().judgeUrl}/${unique('judge')}`;
  }

  // A classroom, optionally with staff.
  async classroom(...staff: Array<{ userId: number }>): Promise<Classroom> {
    const name = unique('room');
    const domjudgeUrl = this.judgeUrl();
    const reply = await this.api.post('/admin/classrooms', {
      token: this.superToken, data: { name, domjudgeUrl },
    });
    expectStatus(reply, 200);
    const classroomId = reply.body.data.classroomId;
    for (const admin of staff) {
      expectStatus(await this.api.post(`/admin/classrooms/${classroomId}/staff`, {
        token: this.superToken, data: { userId: admin.userId },
      }), 200);
    }
    return { classroomId, name, domjudgeUrl };
  }

  async team(classroomId: number, members: Array<{ userId: number }> = []) {
    const name = unique('team');
    const reply = await this.api.post('/admin/groups', {
      token: this.superToken, data: { name, classroomId },
    });
    expectStatus(reply, 200);
    const groupId: number = reply.body.data.groupId;
    for (const member of members) {
      expectStatus(await this.api.post(`/admin/groups/${groupId}/members`, {
        token: this.superToken, data: { userId: member.userId },
      }), 200);
    }
    return { groupId, name };
  }

  // Event request body; override fields as needed.
  eventRequest(classroomId: number, overrides: Record<string, unknown> = {}) {
    return {
      kind: 'EXAM',
      platform: 'DOMJUDGE',
      externalId: unique('c').replace('_', '-'),
      name: unique('paper'),
      startsAt: minutesFromNow(24 * 60),
      endsAt: minutesFromNow(24 * 60 + 90),
      classroomId,
      ...overrides,
    };
  }

  // A draft event.
  async event(classroomId: number, overrides: Record<string, unknown> = {}) {
    const request = this.eventRequest(classroomId, overrides);
    const reply = await this.api.post('/admin/events', { token: this.superToken, data: request });
    expectStatus(reply, 200, 201);
    return { eventId: reply.body.data.event.eventId as number, request };
  }

  async lifecycle(eventId: number, lifecycle: string) {
    return this.api.put(`/admin/events/${eventId}/lifecycle`, {
      token: this.superToken, data: { lifecycle },
    });
  }

  // A published exam with one candidate and their password.
  async examWithCandidate(window: { startsAt: string; endsAt: string }, viaTeam = true) {
    const student = await this.user();
    const room = await this.classroom();
    const team = viaTeam ? await this.team(room.classroomId, [student]) : undefined;
    const { eventId, request } = await this.event(room.classroomId, {
      ...window,
      ...(team ? { teamIds: [team.groupId] } : { userIds: [student.userId] }),
      problems: [{ label: 'A', title: 'Secret problem title', points: 10 }],
    });
    expectStatus(await this.lifecycle(eventId, 'SCHEDULED'), 200);
    const codes = await this.api.post(`/admin/events/${eventId}/passwords/candidates`, {
      token: this.superToken,
    });
    expectStatus(codes, 200);
    const passcode: string = codes.body.data.find((c: any) => c.userId === student.userId).code;
    return { student, room, team, eventId, name: request.name as string, passcode };
  }

  // An examination-mode session for a candidate of examWithCandidate().
  async sitting(exam: { student: Account; passcode: string }): Promise<string> {
    const reply = await this.api.login(exam.student.username, exam.passcode);
    expectStatus(reply, 200);
    expect(reply.body.data.mode).toBe('EXAM');
    return reply.body.data.accessToken;
  }

  // Give a classroom member the judge login of a team (the fake judge accepts "team-<n>").
  async judgeLogin(classroomId: number, userId: number, team = 1, password = 'judge-secret') {
    const reply = await this.api.post(`/admin/classrooms/${classroomId}/domjudge/credentials`, {
      token: this.superToken,
      data: { userId, username: `team-${team}`, password },
    });
    expectStatus(reply, 200);
    return reply.body.data;
  }
}
