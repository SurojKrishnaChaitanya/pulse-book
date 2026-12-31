import { NavLink, Outlet, useNavigate } from 'react-router';
import { useAuth } from '../features/auth/AuthContext';
import type { Role } from '../types/api';

interface NavItem {
  to: string;
  label: string;
}

const NAV_BY_ROLE: Record<Role, NavItem[]> = {
  PATIENT: [
    { to: '/doctors', label: 'Find doctors' },
    { to: '/bookings', label: 'My bookings' },
  ],
  DOCTOR: [
    { to: '/doctor', label: 'Availability' },
    { to: '/doctor/schedule', label: 'Schedule' },
  ],
  ADMIN: [
    { to: '/admin/doctors', label: 'Doctors' },
    { to: '/admin/bookings', label: 'Bookings' },
    { to: '/admin/audit-logs', label: 'Audit logs' },
    { to: '/admin/metrics', label: 'Metrics' },
  ],
};

export function homePathForRole(role: Role): string {
  switch (role) {
    case 'DOCTOR':
      return '/doctor';
    case 'ADMIN':
      return '/admin/doctors';
    default:
      return '/doctors';
  }
}

export function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const handleLogout = async () => {
    await logout();
    void navigate('/login', { replace: true });
  };

  const navItems = user ? NAV_BY_ROLE[user.role] : [];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center justify-between gap-4">
            <NavLink
              to={user ? homePathForRole(user.role) : '/login'}
              className="flex items-center gap-2 text-lg font-bold tracking-tight text-slate-900"
            >
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-sm font-bold text-white">
                PB
              </span>
              <span>PulseBook</span>
            </NavLink>
            {user ? (
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 sm:hidden"
              >
                Sign out
              </button>
            ) : null}
          </div>

          {user ? (
            <div className="flex flex-wrap items-center justify-between gap-3 sm:justify-end">
              <nav aria-label="Main navigation" className="flex flex-wrap gap-1">
                {navItems.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.to === '/doctor'}
                    className={({ isActive }) =>
                      `rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                        isActive
                          ? 'bg-blue-50 text-blue-700'
                          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                      }`
                    }
                  >
                    {item.label}
                  </NavLink>
                ))}
              </nav>
              <div className="hidden items-center gap-3 sm:flex">
                <div className="text-right">
                  <p className="text-xs font-semibold text-slate-900">{user.fullName}</p>
                  <p className="text-[11px] uppercase tracking-wide text-slate-500">{user.role}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Sign out
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}
