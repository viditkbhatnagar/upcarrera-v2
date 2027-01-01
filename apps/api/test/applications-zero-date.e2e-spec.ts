import type { INestApplication } from '@nestjs/common';
import { bootApp } from './app.factory';
import { PrismaService } from '../src/prisma/prisma.service';
import { StudentsService } from '../src/students/students.service';

/**
 * Regression for the 29 Dec 2026 outage: a counsellor's Applications page
 * answered "Couldn't load applications: Internal server error" for every request,
 * while the dashboard cards above it rendered fine.
 *
 * Cause: applications.dob held a legacy zero date ('0000-00-00'). MySQL/MariaDB
 * store that happily, Prisma's query engine REFUSES to deserialize it:
 *
 *   Value out of range for the type: The column `dob` contained an invalid
 *   datetime value with either day or month set to zero.
 *
 * listApplications selected every scalar (no `select`/`omit`), so ONE rotten row
 * anywhere in a user's filtered page took down the whole list -- the aggregates
 * behind the cards survived only because they name their fields explicitly.
 *
 * The list has never shown a date of birth (ApplicationListRow has no such field),
 * so the fix is to stop reading the column. Production sql_mode carries no
 * NO_ZERO_DATE, and the legacy LMS shares this database, so another zero date can
 * arrive at any time -- this must keep holding.
 *
 * The third test pins the hazard itself: reading the same row WITH dob still
 * throws. That is deliberate. It proves the poison is really in the table (so the
 * first two tests cannot pass vacuously), and it records the one place that still
 * reads dob on purpose -- getApplication, whose detail screen renders it, where
 * the blast radius is a single record rather than everyone's list.
 */
describe('Applications survive a legacy zero date in dob (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let service: StudentsService;

  const COUN = 93401; // counsellor (role 6), owns the application via pipeline_user
  const CONSULTANT_ROLE = 6;
  const TAG = 'E2eZeroDob';
  const PHONE = '7012349911';

  let APP = 0;

  const cleanup = async () => {
    await prisma.applications.deleteMany({ where: { name: { startsWith: TAG } } });
    await prisma.users.deleteMany({ where: { id: COUN } });
  };

  beforeAll(async () => {
    ({ app } = await bootApp());
    prisma = app.get(PrismaService);
    service = app.get(StudentsService);
    await cleanup();

    await prisma.users.create({
      data: { id: COUN, name: `${TAG} Counsellor`, role_id: CONSULTANT_ROLE },
    });

    APP = (
      await prisma.applications.create({
        data: {
          name: `${TAG} Legacy Lead`,
          email: `${TAG.toLowerCase()}@e2e-zero-dob.local`,
          phone: PHONE,
          pipeline_user: COUN,
          created_by: COUN,
          created_at: new Date(),
        },
      })
    ).application_id;

    // Prisma cannot WRITE a zero date either, so forge it the way the legacy LMS
    // does: raw SQL with sql_mode relaxed. Both statements must run on ONE pooled
    // connection or the SET lands on a different session than the UPDATE, hence
    // the interactive transaction.
    //
    // sql_mode MUST be put back before this connection returns to the pool.
    // SET SESSION outlives the transaction, so leaving it empty hands the next
    // test a connection with no STRICT_TRANS_TABLES -- writes that should be
    // rejected are silently truncated instead, and unrelated suites fail in
    // ways that look like flakiness.
    await prisma.$transaction(async (tx) => {
      const [{ mode }] = await tx.$queryRawUnsafe<Array<{ mode: string }>>(
        'SELECT @@SESSION.sql_mode AS mode',
      );
      if (!/^[A-Z_,]*$/.test(mode)) {
        throw new Error(`refusing to round-trip an unexpected sql_mode: ${mode}`);
      }
      await tx.$executeRawUnsafe("SET SESSION sql_mode = ''");
      await tx.$executeRawUnsafe(
        `UPDATE applications SET dob = '0000-00-00' WHERE application_id = ${APP}`,
      );
      await tx.$executeRawUnsafe(`SET SESSION sql_mode = '${mode}'`);
    });
  });

  afterAll(async () => {
    await cleanup();
    await app.close();
  });

  const counsellor = { id: COUN, role_id: CONSULTANT_ROLE };

  it('really stored a zero date (guards this spec against passing vacuously)', async () => {
    const raw = await prisma.$queryRawUnsafe<Array<{ dob_raw: string | null }>>(
      `SELECT CAST(dob AS CHAR) AS dob_raw FROM applications WHERE application_id = ${APP}`,
    );
    expect(raw[0]?.dob_raw).toBe('0000-00-00');
  });

  it('lists the application instead of failing the whole page', async () => {
    const res = await service.listApplications(
      { page: 1, limit: 500 } as never,
      counsellor,
    );

    const row = res.items.find((r) => r.application_id === APP);
    expect(row).toBeDefined();
    expect(row?.name).toBe(`${TAG} Legacy Lead`);
    // The row is listed, and the rest of the page came with it.
    expect(res.total).toBeGreaterThanOrEqual(1);
  });

  it('matches the application in the Add Lead duplicate check', async () => {
    const res = await service.findDuplicateApplications({
      phone: PHONE,
    } as never);

    expect(res.duplicate).toBe(true);
    expect(res.matches.map((m) => m.application_id)).toContain(APP);
  });

  it('still rejects a read that asks for dob — the hazard is real, not absent', async () => {
    await expect(
      prisma.applications.findFirst({ where: { application_id: APP } }),
    ).rejects.toThrow(/out of range|day or month set to zero/i);
  });
});
