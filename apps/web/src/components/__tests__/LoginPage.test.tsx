import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import LoginPage from '@/app/login/page';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: null,
    ready: true,
    login: vi.fn().mockRejectedValue(new Error('Invalid email or password')),
  }),
}));

describe('LoginPage UI & Security', () => {
  it('renders email, password with show/hide toggle, remember me, forgot password, and no hardcoded password', async () => {
    render(<LoginPage />);

    const emailInput = screen.getByLabelText(/email address/i) as HTMLInputElement;
    const passwordInput = screen.getByLabelText(/^password$/i) as HTMLInputElement;
    expect(emailInput.value).toBe('');
    expect(passwordInput.value).toBe('');
    expect(passwordInput.type).toBe('password');

    // Toggle password visibility
    fireEvent.click(screen.getByRole('button', { name: /show password/i }));
    expect(passwordInput.type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: /hide password/i }));
    expect(passwordInput.type).toBe('password');

    // Remember Me & Forgot Password link exist
    expect(screen.getByLabelText(/remember me/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /forgot password/i })).toHaveAttribute('href', '/forgot-password');

    // Role directory fills email ONLY (never password)
    fireEvent.click(screen.getByRole('button', { name: /claims officer/i }));
    expect(emailInput.value).toBe('claims@insurecore.test');
    expect(passwordInput.value).toBe('');

    // Invalid email validation
    fireEvent.change(emailInput, { target: { value: 'invalid-email' } });
    fireEvent.change(passwordInput, { target: { value: 'Secret!123' } });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    await waitFor(() => {
      expect(screen.getByText(/enter a valid email address/i)).toBeInTheDocument();
    });
  });
});
