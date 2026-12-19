import { useEffect } from 'react';
import { HashRouter, Routes, Route } from 'react-router-dom';
import Sidebar from './components/Sidebar';
import ErrorBoundary from './components/ErrorBoundary';
import Today from './pages/Today';
import CoursesOverview from './pages/CoursesOverview';
import CourseWorkspace from './pages/CourseWorkspace';
import LearningStudio from './pages/LearningStudio';
import Assignments from './pages/Assignments';
import AssignmentDetail from './pages/AssignmentDetail';
import Guidance from './pages/Guidance';
import Review from './pages/Review';
import Learn from './pages/Learn';
import Exam from './pages/Exam';
import CalendarPage from './pages/CalendarPage';
import Settings from './pages/Settings';
import NotFound from './pages/NotFound';
import { api } from './lib/api';
import { applyTheme, isTheme } from './lib/theme';

function Shell() {
  // The saved theme used to be applied only by the Settings page's own
  // effect, so a light-theme user who never opened Settings got the dark
  // theme for the entire session. Reconcile against the database once at
  // startup, on every route.
  useEffect(() => {
    api
      .settings()
      .then((s) => {
        if (isTheme(s.theme)) applyTheme(s.theme);
      })
      .catch(() => {
        /* backend not up yet — the cached theme stays in effect */
      });
  }, []);

  return (
    <div className="app-shell">
      <Sidebar />
      <div className="main-col">
        <div className="content">
          <ErrorBoundary>
            <Routes>
              <Route path="/" element={<Today />} />
              <Route path="/courses" element={<CoursesOverview />} />
              <Route path="/course/:courseId" element={<CourseWorkspace />} />
              <Route path="/learning-studio" element={<LearningStudio />} />
              <Route path="/assignments" element={<Assignments />} />
              <Route path="/assignments/:id" element={<AssignmentDetail />} />
              <Route path="/guidance" element={<Guidance />} />
              <Route path="/review" element={<Review />} />
              <Route path="/learn" element={<Learn />} />
              <Route path="/exam" element={<Exam />} />
              <Route path="/calendar" element={<CalendarPage />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </ErrorBoundary>
        </div>
      </div>
    </div>
  );
}

function App() {
  return (
    <HashRouter>
      <Shell />
    </HashRouter>
  );
}

export default App;
