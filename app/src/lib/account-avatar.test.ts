// Every account gets its own picture, drawn from nothing but its account id, so it is the same on every device
// and needs no upload or storage.
import { describe, expect, it } from 'vitest';
import { accountAvatar } from './account-avatar';

const signature = (id: string) => {
  const a = accountAvatar(id);
  return `${a.hue}:${a.cells.map((row) => row.map((on) => (on ? '#' : '.')).join('')).join('/')}`;
};

describe('accountAvatar', () => {
  it('draws the same picture for the same account every time', () => {
    expect(accountAvatar('DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i')).toEqual(accountAvatar('DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i'));
    expect(signature(' DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i ')).toBe(signature('DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i'));
  });

  it('draws a different picture for each of many accounts', () => {
    const ids = Array.from({ length: 400 }, (_, i) => `trader${i}11111111111111111111111111111111`);
    ids.push('DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i', 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y', '3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ', 'WryP7sK5uBoqWAg5kWW9onr34xydpoSC2JCehbdqaBd', 'Fb5wScKZAejJq25W6miCmfwg1cfhgnRyrtBYiw5s97bW');
    expect(new Set(ids.map(signature)).size).toBe(ids.length);
  });

  it('is a 5 by 5 grid mirrored left to right', () => {
    for (const id of ['DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i', 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y', '3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ']) {
      const { cells } = accountAvatar(id);
      expect(cells).toHaveLength(5);
      for (const row of cells) {
        expect(row).toHaveLength(5);
        expect(row[0]).toBe(row[4]);
        expect(row[1]).toBe(row[3]);
      }
    }
  });

  it('is never an empty or a solid square', () => {
    for (let i = 0; i < 2000; i++) {
      const filled = accountAvatar(`account-${i}11111111111111111111111111111111`).cells.flat().filter(Boolean).length;
      expect(filled).toBeGreaterThanOrEqual(6);
      expect(filled).toBeLessThanOrEqual(19);
    }
  });

  it('picks a hue on the colour wheel', () => {
    const { hue } = accountAvatar('DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i');
    expect(Number.isInteger(hue)).toBe(true);
    expect(hue).toBeGreaterThanOrEqual(0);
    expect(hue).toBeLessThan(360);
  });
});
