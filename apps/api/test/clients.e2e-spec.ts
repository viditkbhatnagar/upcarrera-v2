import type { INestApplication } from '@nestjs/common';
import type { Server } from 'http';
import request from 'supertest';
import * as bcrypt from 'bcryptjs';
import { ADMIN_CREDENTIALS, authHeader, bootApp, loginAs } from './app.factory';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * B2B Clients (e2e): the /clients routes are admin-only (crm:catalog.manage).
 * Counsellor + student must get 403; admin can create, search and edit.
 */
describe('Clients admin (e2e)', () => {
  let app: INestApplication;
  let http: Server;
  let prisma: PrismaService;

  const TAG = `e2e_cl_${Date.now()}`;
  const PASSWORD = 'ClientsSpec@12345';
  const tokens: Record<string, string> = {};
  const staffIds: number[] = [];
  let clientId = 0;

  async function mkStaff(key: string, roleKey: string) {
    const role = await prisma.user_role.findFirst({ where: { role_key: roleKey } });
    if (!role) throw new Error(`role_key ${roleKey} not seeded`);
    const username = `${TAG}_${key}`;
    const u = await prisma.users.create({
      data: {
        name: `${TAG} ${key}`,
        username,
        role_id: role.id,
        status: 1,
        password: await bcrypt.hash(PASSWORD, 10),
        created_at: new Date(),
      },
    });
    staffIds.push(u.id);
    tokens[key] = await loginAs(http, username, PASSWORD);
  }

  beforeAll(async () => {
    ({ app, http } = await bootApp());
    prisma = app.get(PrismaService);
    tokens.superadmin = await loginAs(http, ADMIN_CREDENTIALS.username, ADMIN_CREDENTIALS.password);
    await mkStaff('admin', 'admin');
    await mkStaff('counsellor', 'counsellor');
    await mkStaff('student', 'student');
  }, 60000);

  afterAll(async () => {
    const clientUsers = await prisma.users.findMany({
      where: { username: { startsWith: TAG }, role_id: 8 },
      select: { id: true },
    });
    const ids = clientUsers.map((u) => u.id);
    await prisma.clients.deleteMany({ where: { user_id: { in: ids } } });
    await prisma.users.deleteMany({ where: { id: { in: [...ids, ...staffIds] } } });
    await app.close();
  });

  it('counsellor and student are forbidden on every clients route', async () => {
    for (const key of ['counsellor', 'student']) {
      const h = authHeader(tokens[key]);
      expect((await request(http).get('/api/clients').set(h)).status).toBe(403);
      expect((await request(http).get('/api/clients/1').set(h)).status).toBe(403);
      expect(
        (await request(http).post('/api/clients').set(h).send({ name: 'x', username: 'x', password: 'password1' }))
          .status,
      ).toBe(403);
      expect((await request(http).patch('/api/clients/1').set(h).send({ name: 'x' })).status).toBe(403);
    }
  });

  it('rejects a short password', async () => {
    const res = await request(http)
      .post('/api/clients')
      .set(authHeader(tokens.admin))
      .send({ name: `${TAG} c`, username: `${TAG}_short`, password: 'short' });
    expect(res.status).toBe(400);
  });

  it('admin creates, searches and edits a client', async () => {
    const h = authHeader(tokens.admin);
    const created = await request(http)
      .post('/api/clients')
      .set(h)
      .send({
        name: `${TAG} Client`,
        username: `${TAG}_client`,
        password: 'password-123',
        business_name: `${TAG} Biz`,
        city: 'Pune',
      });
    expect(created.status).toBe(201);
    clientId = created.body.data.id;
    expect(created.body.data.password).toBeUndefined();

    const found = await request(http).get('/api/clients').query({ q: `${TAG} Biz` }).set(h);
    expect(found.status).toBe(200);
    expect(found.body.data.items.map((c: { id: number }) => c.id)).toContain(clientId);

    const edited = await request(http).patch(`/api/clients/${clientId}`).set(h).send({ city: 'Mumbai', status: 0 });
    expect(edited.status).toBe(200);
    expect(edited.body.data.profile.city).toBe('Mumbai');
  });

  it('super admin bypasses the permission check', async () => {
    expect((await request(http).get('/api/clients').set(authHeader(tokens.superadmin))).status).toBe(200);
  });
});
