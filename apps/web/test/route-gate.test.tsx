/** Pelindung rute web & panel Kesehatan (ADR-0041). */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { Gate, accessibleTo } from '../src/components/RouteGate';
import type { Me } from '../src/lib/api';

const me = (permissions: string[]) => ({ permissions }) as unknown as Me;
const render = (node: React.ReactNode) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>);

describe('RouteGate', () => {
  test('izin menu dibaca dari registry fitur', () => {
    assert.equal(accessibleTo(me([]), '/pipeline'), false);
    assert.equal(accessibleTo(me(['pipeline.view']), '/pipeline'), true);
    assert.equal(accessibleTo(me([]), '/settings/profile'), true, 'menu tanpa pagar izin terbuka untuk semua yang login');
    assert.equal(accessibleTo(me([]), '/settings/health'), false);
    assert.equal(accessibleTo(me(['system.health']), '/settings/health'), true);
  });
  test('salah satu izin cukup bila perms diberikan (Peran & izin: users.roles atau users.manage)', () => {
    assert.equal(accessibleTo(me(['users.manage']), '/settings/roles', ['users.roles', 'users.manage']), true);
    assert.equal(accessibleTo(me([]), '/settings/roles', ['users.roles', 'users.manage']), false);
  });
  test('Gate menampilkan pesan akses ditolak dan tidak merender isi', () => {
    const denied = render(<Gate me={me([])} to="/pipeline"><p>RAHASIA</p></Gate>);
    assert.match(denied, /tidak punya akses/);
    assert.doesNotMatch(denied, /RAHASIA/);
    assert.match(render(<Gate me={me(['pipeline.view'])} to="/pipeline"><p>RAHASIA</p></Gate>), /RAHASIA/);
  });
});
