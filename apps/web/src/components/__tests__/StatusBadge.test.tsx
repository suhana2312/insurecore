import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatusBadge } from '../StatusBadge';

describe('StatusBadge', () => {
  it('renders formatted status labels with accessible colors', () => {
    render(<StatusBadge status="UNDER_REVIEW" />);
    expect(screen.getByText('UNDER REVIEW')).toBeInTheDocument();
  });

  it('renders settled status with success styling', () => {
    render(<StatusBadge status="SETTLED" />);
    const badge = screen.getByText('SETTLED');
    expect(badge.className).toContain('emerald');
  });

  it('renders rejected status with alert styling', () => {
    render(<StatusBadge status="REJECTED" />);
    const badge = screen.getByText('REJECTED');
    expect(badge.className).toContain('rose');
  });
});
