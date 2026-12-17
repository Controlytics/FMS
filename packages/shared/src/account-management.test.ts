import { describe, it, expect } from 'vitest';
import { canManageAccount } from './account-management.js';

// Shipped levels: SUPER_ADMIN 6, ADMIN 5, SUPERVISOR 4, QA 3, MANAGER / SHIFTOFFICER / OPERATOR 1.
describe('canManageAccount (WAPT-07)', () => {
  it('a Super Admin manages every account, its own rank and unknown levels included', () => {
    expect(canManageAccount('SUPER_ADMIN', 6, 6)).toBe(true);
    expect(canManageAccount('SUPER_ADMIN', 6, 5)).toBe(true);
    expect(canManageAccount('SUPER_ADMIN', undefined, undefined)).toBe(true);
  });

  it('an Admin manages every lower rank', () => {
    for (const level of [4, 3, 1]) expect(canManageAccount('ADMIN', 5, level)).toBe(true);
  });

  it('an Admin does NOT manage another Admin (same rank) nor anything higher', () => {
    expect(canManageAccount('ADMIN', 5, 5)).toBe(false);
    expect(canManageAccount('ADMIN', 5, 6)).toBe(false);
  });

  it('no role manages a peer: a custom level-1 role with user rights cannot manage an Operator (level 1)', () => {
    expect(canManageAccount('CUSTOM', 1, 1)).toBe(false);
  });

  it('fails closed when a level is not known', () => {
    expect(canManageAccount('ADMIN', undefined, 1)).toBe(false);
    expect(canManageAccount('ADMIN', 5, undefined)).toBe(false);
    expect(canManageAccount('ADMIN', null, null)).toBe(false);
  });
});
