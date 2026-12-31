import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link, Navigate, useNavigate } from 'react-router';
import { z } from 'zod';
import { homePathForRole } from '../../components/Layout';
import { toApiError } from '../../lib/errors';
import { getBrowserTimezone } from '../../lib/time';
import { useAuth } from './AuthContext';

const COMMON_TIMEZONES = [
  'UTC',
  'Asia/Kolkata',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Singapore',
  'Australia/Sydney',
];

const registerSchema = z
  .object({
    fullName: z.string().trim().min(1, 'Full name is required').max(120),
    email: z.email('Enter a valid email address'),
    password: z.string().min(10, 'Password must be at least 10 characters').max(128),
    role: z.enum(['PATIENT', 'DOCTOR']),
    timezone: z.string().trim().min(1, 'Timezone is required'),
    specialty: z.string().trim().max(80).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.role === 'DOCTOR' && (!data.specialty || data.specialty.length === 0)) {
      ctx.addIssue({
        code: 'custom',
        path: ['specialty'],
        message: 'Specialty is required for doctors',
      });
    }
  });

type RegisterFormValues = z.infer<typeof registerSchema>;

export function RegisterPage() {
  const { user, register: registerUser } = useAuth();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const browserTz = getBrowserTimezone();
  const tzOptions = COMMON_TIMEZONES.includes(browserTz)
    ? COMMON_TIMEZONES
    : [browserTz, ...COMMON_TIMEZONES];

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<RegisterFormValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      role: 'PATIENT',
      timezone: browserTz,
    },
  });

  const selectedRole = watch('role');

  if (user) {
    return <Navigate to={homePathForRole(user.role)} replace />;
  }

  const onSubmit = async (values: RegisterFormValues) => {
    setServerError(null);
    try {
      const payload =
        values.role === 'DOCTOR'
          ? {
              fullName: values.fullName,
              email: values.email,
              password: values.password,
              role: values.role,
              timezone: values.timezone,
              specialty: values.specialty ?? '',
            }
          : {
              fullName: values.fullName,
              email: values.email,
              password: values.password,
              role: values.role,
              timezone: values.timezone,
            };
      const auth = await registerUser(payload);
      void navigate(homePathForRole(auth.user.role), { replace: true });
    } catch (err) {
      setServerError(toApiError(err).message);
    }
  };

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-12">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <h1 className="text-xl font-bold text-slate-900">Create your PulseBook account</h1>
        <p className="mt-1 text-sm text-slate-500">Book appointments or manage clinic hours.</p>

        <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4" noValidate>
          {serverError ? (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
            >
              {serverError}
            </div>
          ) : null}

          <div>
            <label htmlFor="fullName" className="block text-sm font-medium text-slate-700">
              Full name
            </label>
            <input
              id="fullName"
              type="text"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              {...register('fullName')}
            />
            {errors.fullName ? (
              <p className="mt-1 text-xs text-red-600">{errors.fullName.message}</p>
            ) : null}
          </div>

          <div>
            <label htmlFor="email" className="block text-sm font-medium text-slate-700">
              Email
            </label>
            <input
              id="email"
              type="email"
              autoComplete="email"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              {...register('email')}
            />
            {errors.email ? (
              <p className="mt-1 text-xs text-red-600">{errors.email.message}</p>
            ) : null}
          </div>

          <div>
            <label htmlFor="password" className="block text-sm font-medium text-slate-700">
              Password (min 10 characters)
            </label>
            <input
              id="password"
              type="password"
              autoComplete="new-password"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              {...register('password')}
            />
            {errors.password ? (
              <p className="mt-1 text-xs text-red-600">{errors.password.message}</p>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="role" className="block text-sm font-medium text-slate-700">
                Account type
              </label>
              <select
                id="role"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                {...register('role')}
              >
                <option value="PATIENT">Patient</option>
                <option value="DOCTOR">Doctor</option>
              </select>
            </div>
            <div>
              <label htmlFor="timezone" className="block text-sm font-medium text-slate-700">
                Timezone
              </label>
              <select
                id="timezone"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                {...register('timezone')}
              >
                {tzOptions.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {selectedRole === 'DOCTOR' ? (
            <div>
              <label htmlFor="specialty" className="block text-sm font-medium text-slate-700">
                Specialty
              </label>
              <input
                id="specialty"
                type="text"
                placeholder="e.g. Cardiology"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                {...register('specialty')}
              />
              {errors.specialty ? (
                <p className="mt-1 text-xs text-red-600">{errors.specialty.message}</p>
              ) : null}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
          >
            {isSubmitting ? 'Creating account...' : 'Create account'}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-slate-600">
          Already have an account?{' '}
          <Link to="/login" className="font-semibold text-blue-600 hover:text-blue-700">
            Sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
