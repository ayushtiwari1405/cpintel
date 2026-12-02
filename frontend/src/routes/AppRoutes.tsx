import { Routes, Route, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuthStore } from '@/store/authStore'
import { useAuth } from '@/contexts/AuthContext'
import { homeFor, isAdmin } from '@/utils/roles'
import { lazy, Suspense, useEffect } from 'react'
import { LoadingScreen } from '@/components/common/LoadingScreen'
import { ErrorBoundary } from '@/components/common/ErrorBoundary'

const LoginPage         = lazy(() => import('@/pages/LoginPage'))
const ForgotPasswordPage = lazy(() => import('@/pages/ForgotPasswordPage'))
const ResetPasswordPage  = lazy(() => import('@/pages/ResetPasswordPage'))
const DashboardPage     = lazy(() => import('@/pages/DashboardPage'))
const AnalyticsPage     = lazy(() => import('@/pages/AnalyticsPage'))
const RoadmapPage       = lazy(() => import('@/pages/RoadmapPage'))
const RecommendationsPage = lazy(() => import('@/pages/RecommendationsPage'))
const GauntletPage      = lazy(() => import('@/pages/GauntletPage'))
const PlatformsPage     = lazy(() => import('@/pages/PlatformsPage'))
const PracticePage      = lazy(() => import('@/pages/PracticePage'))
const CompetePage       = lazy(() => import('@/pages/CompetePage'))
const ProfilePage       = lazy(() => import('@/pages/ProfilePage'))
const AppLayout         = lazy(() => import('@/layouts/AppLayout'))
const AdminOverview     = lazy(() => import('@/pages/admin/AdminOverviewPage'))
const AdminUsers        = lazy(() => import('@/pages/admin/AdminUsersPage'))
const AdminAudit        = lazy(() => import('@/pages/admin/AdminAuditPage'))
const AdminFiles        = lazy(() => import('@/pages/admin/AdminContestFilesPage'))
const AdminClassrooms   = lazy(() => import('@/pages/admin/AdminClassroomsPage'))
const AdminClassroom    = lazy(() => import('@/pages/admin/AdminClassroomDetailPage'))
const AdminLab          = lazy(() => import('@/pages/admin/AdminLabPage'))
const AdminClassDashboard   = lazy(() => import('@/pages/admin/AdminClassroomDashboardPage'))
const AdminStudentDashboard = lazy(() => import('@/pages/admin/AdminStudentDashboardPage'))
const AdminLabEdit      = lazy(() => import('@/pages/admin/AdminLabEditPage'))
const LabsPage          = lazy(() => import('@/pages/LabsPage'))
const LabProblemPage    = lazy(() => import('@/pages/LabProblemPage'))
const LabCsesPage       = lazy(() => import('@/pages/LabCsesPage'))
const AdminGroups       = lazy(() => import('@/pages/admin/AdminGroupsPage'))
const AdminGroupDetail  = lazy(() => import('@/pages/admin/AdminGroupDetailPage'))
const AdminGroupContest = lazy(() => import('@/pages/admin/AdminGroupContestPage'))
const AdminExams        = lazy(() => import('@/pages/admin/AdminExamsPage'))
const AdminExamDetail   = lazy(() => import('@/pages/admin/AdminExamDetailPage'))
const GroupsPage        = lazy(() => import('@/pages/GroupsPage'))
const ExtensionPage     = lazy(() => import('@/pages/ExtensionPage'))
const DownloadPage      = lazy(() => import('@/pages/DownloadPage'))
const EvaluatePage      = lazy(() => import('@/pages/EvaluatePage'))
const QuestionBankPage  = lazy(() => import('@/pages/QuestionBankPage'))
const VisualisePage     = lazy(() => import('@/pages/VisualisePage'))

/**
 * Signed in — and in the right mode for where they are going.
 *
 * <p>An examination session (signed in with the password on a slip) lives at /exam and nowhere
 * else; an ordinary one never sees /exam. The server enforces the same split on every request,
 * so this only keeps the screens from offering what would be refused.
 */
/**
 * A guard's redirect: <Navigate replace>, except that it fires again on every location update.
 *
 * The router applies location changes in a transition, while signing in or out changes the
 * auth store at once. So a guard can draw its redirect before the router has moved, and if Back
 * is pressed before the new page is drawn, the pending move is dropped and the router returns to
 * the location already on screen. <Navigate> fires only when its target changes, so it never
 * fired again and the page stayed blank. Keying the effect on the location sends it again.
 */
function GuardRedirect({ to }: { to: string }) {
  const navigate = useNavigate()
  const location = useLocation()
  useEffect(() => {
    navigate(to, { replace: true })
  }, [navigate, to, location])
  return null
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuth()
  const mode = useAuthStore(s => s.mode)
  const { pathname } = useLocation()
  if (!isAuthenticated) return <GuardRedirect to="/login" />
  if (mode === 'EXAM' && pathname !== '/exam') return <GuardRedirect to="/exam" />
  if (mode !== 'EXAM' && pathname === '/exam') return <GuardRedirect to="/compete" />
  return <>{children}</>
}

/**
 * The paper an examination session was signed in for, and nothing else.
 *
 * An examination session with no paper to show cannot be sent anywhere: /login sends anyone
 * signed in home, and home sends an examination session back here, so the tab redirected for
 * ever. It is ended instead, and the guards then send it to sign in.
 */
function ExamModePage() {
  const examId = useAuthStore(s => s.examId)
  const { logout } = useAuth()
  useEffect(() => {
    if (examId == null) logout()
  }, [examId, logout])
  return examId == null ? null : <CompetePage examOnly={examId} />
}

function GuestRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuth()
  const { user } = useAuth()
  return !isAuthenticated ? <>{children}</> : <GuardRedirect to={homeFor(user)} />
}

/**
 * Open to everyone, inside the app's layout for someone signed in and on its own otherwise — a
 * lab administrator installs the desktop app before any student has signed in.
 */
function SignedInOrNot() {
  const { isAuthenticated } = useAuth()
  if (isAuthenticated) return <AppLayout />
  return (
    <div className="min-h-screen bg-gray-950 px-6 py-10">
      <div className="mx-auto max-w-2xl"><Outlet /></div>
    </div>
  )
}

/** The landing page for whoever is signed in. */
function Home() {
  const { user } = useAuth()
  return <Navigate to={homeFor(user)} replace />
}

/**
 * The student pages. Admins and superadmins run the console and are not students here, so
 * they are sent to it instead — the sidebar does not offer these pages to them either.
 */
function StudentOnly() {
  const { user } = useAuth()
  return isAdmin(user) ? <Navigate to="/admin" replace /> : <Outlet />
}

/**
 * Keeps the console out of an ordinary user's way.
 *
 * This is presentation, not protection — every /api/admin route is checked against the role in
 * the token on the server, so a user who edits their stored profile to say ADMIN gets these
 * screens and nothing to put in them. Sending them to the dashboard rather than showing a
 * refusal keeps the console invisible to people who have no business knowing it is there.
 */
function AdminRoute({ children }: { children: React.ReactNode }) {
  const { user } = useAuth()
  return isAdmin(user) ? <>{children}</> : <Navigate to="/dashboard" replace />
}

export function AppRoutes() {
  return (
    <ErrorBoundary scope="this page">
      <Suspense fallback={<LoadingScreen />}>
      <Routes>
        <Route path="/" element={<Home />} />

        <Route path="/login" element={
          <GuestRoute><LoginPage /></GuestRoute>
        } />

        {/*
          Both password screens are guest routes for the same reason the sign-in page is: the
          person opening them is, by definition, the one who cannot get in. Somebody already
          signed in who wants a new password has a better path — their profile, where the
          current password is asked for — so they are sent to the dashboard rather than shown
          a form that would sign them out of the session they are using.

          The reset link was dead until now: the sign-in page has offered "Forgot password?"
          since it was written, and there was no route behind it.
        */}
        <Route path="/forgot-password" element={
          <GuestRoute><ForgotPasswordPage /></GuestRoute>
        } />
        <Route path="/reset-password" element={
          <GuestRoute><ResetPasswordPage /></GuestRoute>
        } />

        {/* The desktop app's installers and how to install them. */}
        <Route element={<SignedInOrNot />}>
          <Route path="/download" element={<DownloadPage />} />
        </Route>

        <Route element={
          <ProtectedRoute><AppLayout /></ProtectedRoute>
        }>
          <Route element={<StudentOnly />}>
          <Route path="/dashboard"       element={<DashboardPage />} />
          <Route path="/analytics"       element={<AnalyticsPage />} />
          <Route path="/recommendations" element={<RecommendationsPage />} />
          <Route path="/roadmap"         element={<RoadmapPage />} />
          <Route path="/roadmap/gauntlet" element={<GauntletPage />} />
          <Route path="/practice"        element={
            <ErrorBoundary scope="the practice workspace"><PracticePage /></ErrorBoundary>} />
          {/* Keyed, so moving between the two starts a fresh page rather than carrying one
              half's open contest or paper across into the other. */}
          <Route path="/compete"         element={
            <ErrorBoundary scope="the contest workspace">
              <CompetePage key="contests" section="contests" />
            </ErrorBoundary>} />
          <Route path="/exams"           element={
            <ErrorBoundary scope="the examination workspace">
              <CompetePage key="exams" section="exams" />
            </ErrorBoundary>} />
          <Route path="/exam"            element={
            <ErrorBoundary scope="the examination"><ExamModePage /></ErrorBoundary>} />
          <Route path="/labs"            element={<LabsPage />} />
          <Route path="/labs/problems/:problemId" element={
            <ErrorBoundary scope="the LeetCode workspace"><LabProblemPage /></ErrorBoundary>} />
          <Route path="/labs/cses/:problemId" element={
            <ErrorBoundary scope="the CSES workspace"><LabCsesPage /></ErrorBoundary>} />
          <Route path="/platforms"       element={<PlatformsPage />} />
          {/* Where connecting Codeforces sends somebody whose browser has no extension. */}
          <Route path="/extension"       element={<ExtensionPage />} />
          {/* Marking, for whoever an admin made a teaching assistant in a classroom. */}
          <Route path="/evaluate"        element={<EvaluatePage />} />
          {/* A team is stored as a contest group; the name people use for it is "team",
              which is what the navigation and every screen say. The old path still works so
              a bookmark from before the rename does not dead-end. */}
          <Route path="/teams"           element={<GroupsPage />} />
          <Route path="/groups"          element={<Navigate to="/teams" replace />} />
          </Route>

          <Route path="/profile"         element={<ProfilePage />} />
          {/* Admins and TAs alike: the server decides per classroom who may read and edit. */}
          <Route path="/questions"       element={<QuestionBankPage />} />
          {/* The code visualiser: students and teaching staff alike. Who sees it in the
              navigation is still to be decided; the page itself needs nothing from the server. */}
          <Route path="/visualise"       element={
            <ErrorBoundary scope="the code visualiser"><VisualisePage /></ErrorBoundary>} />

          <Route path="/admin"               element={<AdminRoute><AdminOverview /></AdminRoute>} />
          <Route path="/admin/users"         element={<AdminRoute><AdminUsers /></AdminRoute>} />
          <Route path="/admin/audit"         element={<AdminRoute><AdminAudit /></AdminRoute>} />
          <Route path="/admin/contest-files" element={<AdminRoute><AdminFiles /></AdminRoute>} />
          <Route path="/admin/classrooms"    element={<AdminRoute><AdminClassrooms /></AdminRoute>} />
          <Route path="/admin/classrooms/:classroomId"
                 element={<AdminRoute><AdminClassroom /></AdminRoute>} />
          <Route path="/admin/classrooms/:classroomId/dashboard"
                 element={<AdminRoute><AdminClassDashboard /></AdminRoute>} />
          <Route path="/admin/classrooms/:classroomId/students/:userId"
                 element={<AdminRoute><AdminStudentDashboard /></AdminRoute>} />
          <Route path="/admin/classrooms/:classroomId/labs/new"
                 element={<AdminRoute><AdminLabEdit key="new" /></AdminRoute>} />
          <Route path="/admin/classrooms/:classroomId/labs/:labId"
                 element={<AdminRoute><AdminLab /></AdminRoute>} />
          <Route path="/admin/classrooms/:classroomId/labs/:labId/edit"
                 element={<AdminRoute><AdminLabEdit key="edit" /></AdminRoute>} />
          <Route path="/admin/teams"         element={<AdminRoute><AdminGroups /></AdminRoute>} />
          <Route path="/admin/teams/:groupId"
            element={<AdminRoute><AdminGroupDetail /></AdminRoute>} />
          <Route path="/admin/groups"        element={<Navigate to="/admin/teams" replace />} />
          <Route path="/admin/groups/:groupId"
            element={<AdminRoute><AdminGroupDetail /></AdminRoute>} />
          <Route path="/admin/groups/contests/:contestId"
            element={<AdminRoute><AdminGroupContest /></AdminRoute>} />
          <Route path="/admin/exams"         element={<AdminRoute><AdminExams /></AdminRoute>} />
          <Route path="/admin/exams/:examId"
            element={<AdminRoute><AdminExamDetail /></AdminRoute>} />
        </Route>

        <Route path="*" element={<Home />} />
      </Routes>
      </Suspense>
    </ErrorBoundary>
  )
}
