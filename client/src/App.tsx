import Workouts from './pages/Workouts';
import SignIn from './pages/SignIn';
import SignUp from './pages/SignUp';
import StatusPage from './features/status/StatusPage';
import PrivacyPage from './features/privacy/PrivacyPage';
import ErrorProvider from './context/ErrorProvider';
import UserProvider from './context/UserProvider';
import useTimeZoneSync from './hooks/useTimeZoneSync';
import { BrowserRouter, Routes, Route } from 'react-router-dom';

function TimeZoneSync() {
  useTimeZoneSync();
  return null;
}

function App() {

  return (
    <>
      <UserProvider>
        <TimeZoneSync />
        <ErrorProvider>
          <BrowserRouter>
            <Routes>
              <Route path='/' element={<Workouts />} />
              <Route path='/workout-log' element={<Workouts />} />
              <Route path='/sign-in' element={<SignIn />} />
              <Route path='/sign-up' element={<SignUp />} />
              <Route path='/status' element={<StatusPage />} />
              <Route path='/privacy' element={<PrivacyPage />} />
            </Routes>
          </BrowserRouter>
        </ErrorProvider>
      </UserProvider>
    </>
  );
}

export default App;
