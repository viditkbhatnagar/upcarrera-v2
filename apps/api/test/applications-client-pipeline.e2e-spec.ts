import type { INestApplication } from '@nestjs/common';
import type { Server } from 'http';
import request from 'supertest';
import * as bcrypt from 'bcryptjs';
import {
  ADMIN_CREDENTIALS,
  authHeader,
  bootApp,
  loginAs,
  purgeUsersByUsername,
} from './app.factory';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * B2B client attribution on applications (e2e, migration 011).
 *
 *  - a client (users.role_id = 8) can be attached when adm_pipeline = 'client';
 *  - a user that is not a live client is refused, as is a client on another pipeline;
 *  - switching the pipeline away from 'client' clears client_id;
 *  - REGRESSION GUARD: pipeline_user stays the owning counsellor, so a lead
 *    attributed to a client is still visible to (and reachable by) that counsellor.
 */
describe('Applications client pipeline (e2e)', () => {
  let app: INestApplication;
  let http: Server;
  let prisma: PrismaService;
  let adminToken: string;

  const TAG = 'E2eClPipeQz';
  const DOMAIN = 'e2e-clpipe.local';
  const U_COUNSELLOR = 'e2e_clpipe_counsellor';
  const U_CLIENT = 'e2e_clpipe_client';
  const U_DELETED_CLIENT = 'e2e_clpipe_client_gone';
  const U_STUDENTISH = 'e2e_clpipe_notclient';
  const PASSWORD = 'ClientPipe@12345';

  let counsellorId: number;
  let clientId: number;
  let deletedClientId: number;
  let nonClientId: number;
  let appId: number;
  let phoneSeq = 0;

  const nextPhone = () => `70123${String(70000 + ++phoneSeq)}`;

  async function cleanup(): Promise<void> {
    const apps = await prisma.applications.findMany({
      where: { OR: [{ name: { contains: TAG } }, { email: { endsWith: `@${DOMAIN}` } }] },
      select: { application_id: true },
    });
    const ids = apps.map((a) => a.application_id);
    if (ids.length) {
      await prisma.application_stage_log.deleteMany({ where: { application_id: { in: ids } } });
      await prisma.qualification.deleteMany({ where: { application_id: { in: ids } } });
      await prisma.applications.deleteMany({ where: { application_id: { in: ids } } });
    }
    for (const u of [U_COUNSELLOR, U_CLIENT, U_DELETED_CLIENT, U_STUDENTISH]) {
      await purgeUsersByUsername(app, u);
    }
  }

  const mkUser = async (username: string, role_id: number, extra: object = {}) =>
    (
      await prisma.users.create({
        data: {
          name: `${TAG} ${username}`,
          username,
          password: await bcrypt.hash(PASSWORD, 10),
          role_id,
          status: 1,
          created_at: new Date(),
          ...extra,
        },
      })
    ).id;

  const createLead = (token: string, body: object) =>
    request(http)
      .post('/api/applications')
      .set(authHeader(token))
      .send({
        name: `${TAG} Lead`,
        email: `lead${phoneSeq}@${DOMAIN}`,
        phone: nextPhone(),
        ...body,
      });

  const patchAcademic = (token: string, id: number, body: object) =>
    request(http).patch(`/api/applications/${id}/academic`).set(authHeader(token)).send(body);

  const row = (id = appId) =>
    prisma.applications.findUniqueOrThrow({ where: { application_id: id } });

  beforeAll(async () => {
    ({ app, http } = await bootApp());
    prisma = app.get(PrismaService);
    adminToken = await loginAs(http, ADMIN_CREDENTIALS.username, ADMIN_CREDENTIALS.password);
    await cleanup();

    counsellorId = await mkUser(U_COUNSELLOR, 6);
    clientId = await mkUser(U_CLIENT, 8);
    deletedClientId = await mkUser(U_DELETED_CLIENT, 8, { deleted_at: new Date() });
    nonClientId = await mkUser(U_STUDENTISH, 6);
  });

  beforeEach(async () => {
    appId = (
      await prisma.applications.create({
        data: {
          name: `${TAG} Row ${++phoneSeq}`,
          email: `row${phoneSeq}@${DOMAIN}`,
          phone: nextPhone(),
          pipeline_user: counsellorId,
          adm_pipeline: 'consultant',
          created_at: new Date(),
        },
      })
    ).application_id;
  });

  afterAll(async () => {
    await cleanup();
    await app.close();
  });

  it('attaches a client on create when the pipeline is client, owner untouched', async () => {
    const res = await createLead(adminToken, {
      adm_pipeline: 'client',
      client_id: clientId,
      pipeline_user: counsellorId,
    });
    expect(res.status).toBe(201);
    const saved = await row(res.body.data.application_id);
    expect(saved.adm_pipeline).toBe('client');
    expect(saved.client_id).toBe(clientId);
    expect(saved.pipeline_user).toBe(counsellorId);
  });

  it('attaches a client on edit and returns its name on the detail payload', async () => {
    const res = await patchAcademic(adminToken, appId, { adm_pipeline: 'client', client_id: clientId });
    expect(res.status).toBe(200);
    const saved = await row();
    expect(saved.client_id).toBe(clientId);
    expect(saved.pipeline_user).toBe(counsellorId);

    const detail = await request(http).get(`/api/applications/${appId}`).set(authHeader(adminToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.adm_pipeline).toBe('client');
    expect(detail.body.data.client_id).toBe(clientId);
    expect(detail.body.data.client_name).toBe(`${TAG} ${U_CLIENT}`);
    expect(detail.body.data.consultant_id).toBe(counsellorId);
  });

  it('refuses a user who is not a B2B client, and a deleted client', async () => {
    for (const bad of [nonClientId, deletedClientId, 2_000_000_000]) {
      const res = await patchAcademic(adminToken, appId, { adm_pipeline: 'client', client_id: bad });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toMatch(/not a B2B client/i);
    }
    expect((await row()).client_id).toBeNull();
  });

  it('refuses a client on a non-client pipeline and a client pipeline with no client', async () => {
    const wrongPipeline = await patchAcademic(adminToken, appId, {
      adm_pipeline: 'direct',
      client_id: clientId,
    });
    expect(wrongPipeline.status).toBe(400);
    const noClient = await patchAcademic(adminToken, appId, { adm_pipeline: 'client' });
    expect(noClient.status).toBe(400);
    const badEnum = await patchAcademic(adminToken, appId, { adm_pipeline: 'partner' });
    expect(badEnum.status).toBe(400);
  });

  it('clears the client when the pipeline is switched away from client', async () => {
    await patchAcademic(adminToken, appId, { adm_pipeline: 'client', client_id: clientId });
    expect((await row()).client_id).toBe(clientId);
    const res = await patchAcademic(adminToken, appId, { adm_pipeline: 'direct' });
    expect(res.status).toBe(200);
    const saved = await row();
    expect(saved.adm_pipeline).toBe('direct');
    expect(saved.client_id).toBeNull();
    expect(saved.pipeline_user).toBe(counsellorId);
  });

  it('REGRESSION: a client-attributed lead stays visible to its owning counsellor', async () => {
    await patchAcademic(adminToken, appId, { adm_pipeline: 'client', client_id: clientId });
    const counsellorToken = await loginAs(http, U_COUNSELLOR, PASSWORD);

    const list = await request(http)
      .get('/api/applications')
      .query({ page: 1, limit: 50, search: TAG })
      .set(authHeader(counsellorToken));
    expect(list.status).toBe(200);
    const found = (list.body.data.items as Array<{ application_id: number; client_name?: string }>).find(
      (r) => r.application_id === appId,
    );
    expect(found).toBeDefined();
    expect(found!.client_name).toBe(`${TAG} ${U_CLIENT}`);

    const detail = await request(http).get(`/api/applications/${appId}`).set(authHeader(counsellorToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.owner.consultant_id).toBe(counsellorId);
  });

  it('REGRESSION: a counsellor-created client lead is owned by that counsellor, not the client', async () => {
    const counsellorToken = await loginAs(http, U_COUNSELLOR, PASSWORD);
    const res = await createLead(counsellorToken, { adm_pipeline: 'client', client_id: clientId });
    expect(res.status).toBe(201);
    const saved = await row(res.body.data.application_id);
    expect(saved.pipeline_user).toBe(counsellorId);
    expect(saved.client_id).toBe(clientId);
  });

  it('serves the client picker to a counsellor (names only) while /clients stays admin-only', async () => {
    const counsellorToken = await loginAs(http, U_COUNSELLOR, PASSWORD);
    const options = await request(http).get('/api/clients/options').set(authHeader(counsellorToken));
    expect(options.status).toBe(200);
    const items = options.body.data as Array<Record<string, unknown>>;
    const mine = items.find((c) => c.id === clientId);
    expect(mine).toEqual({ id: clientId, name: `${TAG} ${U_CLIENT}` });
    expect(items.some((c) => c.id === deletedClientId)).toBe(false);

    const full = await request(http).get('/api/clients').set(authHeader(counsellorToken));
    expect(full.status).toBe(403);
  });
});
