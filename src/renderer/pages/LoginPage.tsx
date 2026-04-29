import React, { useState } from 'react';
import { useAuthStore } from '../store/authStore';

export const LoginPage: React.FC = () => {
  const { login, register, loginWithGoogle, isLoading, error, clearError } = useAuthStore();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isRegisterMode, setIsRegisterMode] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    if (!email || !password) return;

    if (isRegisterMode) {
      if (password.length < 6) {
        setValidationError('Password must be at least 6 characters');
        return;
      }
      if (password !== confirmPassword) {
        setValidationError('Passwords do not match');
        return;
      }
      await register(email, password);
    } else {
      await login(email, password);
    }
  };

  const handleGoogleLogin = async () => {
    await loginWithGoogle();
  };

  const toggleMode = () => {
    setIsRegisterMode(!isRegisterMode);
    setValidationError(null);
    clearError();
    setConfirmPassword('');
  };

  const displayError = validationError || error;

  return (
    <div className="page login-page">
      <div className="login-container">
        <div className="login-header">
          <div className="logo">
            <svg width="48" height="48" viewBox="0 0 48 48" fill="none">
              <circle cx="24" cy="24" r="22" stroke="#4F46E5" strokeWidth="3" />
              <path d="M16 28L22 22L26 26L32 20" stroke="#4F46E5" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="18" cy="18" r="3" fill="#4F46E5" opacity="0.6" />
            </svg>
          </div>
          <h1>PhotoSync</h1>
          <p className="subtitle">
            {isRegisterMode ? 'Create your account' : 'Sync your photos to the cloud'}
          </p>
        </div>

        {displayError && (
          <div className="error-banner" onClick={() => { clearError(); setValidationError(null); }}>
            {displayError}
          </div>
        )}

        <form onSubmit={handleSubmit} className="login-form">
          <div className="form-group">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoFocus
              required
            />
          </div>

          <div className="form-group">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={isRegisterMode ? 'Min 6 characters' : 'Your password'}
              required
              minLength={isRegisterMode ? 6 : undefined}
            />
          </div>

          {isRegisterMode && (
            <div className="form-group">
              <label htmlFor="confirmPassword">Confirm Password</label>
              <input
                id="confirmPassword"
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Repeat your password"
                required
              />
            </div>
          )}

          <button
            type="submit"
            className="btn btn-primary btn-full"
            disabled={isLoading}
          >
            {isLoading
              ? (isRegisterMode ? 'Creating account...' : 'Signing in...')
              : (isRegisterMode ? 'Create Account' : 'Sign In')
            }
          </button>
        </form>

        <div className="divider">
          <span>or</span>
        </div>

        <button
          className="btn btn-google btn-full"
          onClick={handleGoogleLogin}
          disabled={isLoading}
        >
          <svg width="20" height="20" viewBox="0 0 24 24">
            <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/>
            <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
            <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
            <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
          </svg>
          Continue with Google
        </button>

        <div className="auth-toggle">
          {isRegisterMode ? (
            <p>Already have an account? <button className="btn btn-text" onClick={toggleMode}>Sign In</button></p>
          ) : (
            <p>Don't have an account? <button className="btn btn-text" onClick={toggleMode}>Sign Up</button></p>
          )}
        </div>
      </div>
    </div>
  );
};
