import { createBrowserRouter, Navigate } from 'react-router';
import { Layout } from './components/Layout';
import { RequireAuth } from './components/RequireAuth';
import { AdminAuditLogsPage } from './features/admin/AdminAuditLogsPage';
import { AdminBookingsPage } from './features/admin/AdminBookingsPage';
import { AdminDoctorsPage } from './features/admin/AdminDoctorsPage';
import { AdminMetricsPage } from './features/admin/AdminMetricsPage';
import { LoginPage } from './features/auth/LoginPage';
import { RegisterPage } from './features/auth/RegisterPage';
import { PatientBookingsPage } from './features/bookings/PatientBookingsPage';
import { DoctorDashboardPage } from './features/doctor-dashboard/DoctorDashboardPage';
import { DoctorSchedulePage } from './features/doctor-dashboard/DoctorSchedulePage';
import { DoctorsListPage } from './features/doctors/DoctorsListPage';
import { DoctorSlotsPage } from './features/slots/DoctorSlotsPage';

export const router = createBrowserRouter([
  { path: '/login', element: <LoginPage /> },
  { path: '/register', element: <RegisterPage /> },
  {
    element: <RequireAuth />,
    children: [
      {
        element: <Layout />,
        children: [
          { path: '/', element: <Navigate to="/doctors" replace /> },
          {
            element: <RequireAuth allowedRoles={['PATIENT']} />,
            children: [
              { path: '/doctors', element: <DoctorsListPage /> },
              { path: '/doctors/:doctorId', element: <DoctorSlotsPage /> },
              { path: '/bookings', element: <PatientBookingsPage /> },
            ],
          },
          {
            element: <RequireAuth allowedRoles={['DOCTOR']} />,
            children: [
              { path: '/doctor', element: <DoctorDashboardPage /> },
              { path: '/doctor/schedule', element: <DoctorSchedulePage /> },
            ],
          },
          {
            element: <RequireAuth allowedRoles={['ADMIN']} />,
            children: [
              { path: '/admin/doctors', element: <AdminDoctorsPage /> },
              { path: '/admin/bookings', element: <AdminBookingsPage /> },
              { path: '/admin/audit-logs', element: <AdminAuditLogsPage /> },
              { path: '/admin/metrics', element: <AdminMetricsPage /> },
            ],
          },
        ],
      },
    ],
  },
  { path: '*', element: <Navigate to="/login" replace /> },
]);
