import { Router } from 'express';
import type { Prisma } from '@prisma/client';
import { hrMappingUpdateSchema, PERMISSIONS, type HrMappingBoard } from '@app/shared';
import { audit } from '../../lib/audit';
import { fullName } from '../../lib/employees';
import { badRequest, forbidden } from '../../lib/errors';
import { prisma } from '../../lib/prisma';
import { employeeScopeWhere } from '../../lib/scope';
import { parse } from '../../lib/validate';
import { requirePermission } from '../../middleware/auth';

/**
 * HR mapping board: which HR Business Partner (profile scope ASSIGNED) looks after which employee.
 * A mapped employee joins that HRBP's scope on top of any business units / locations they cover.
 */
export const hrMappingRouter = Router();
hrMappingRouter.use(requirePermission(PERMISSIONS.EMPLOYEES_MANAGE));

const notExited: Prisma.UserWhereInput = { status: { not: 'EXITED' } };
const partnerWhere: Prisma.UserWhereInput = { ...notExited, profile: { scope: 'ASSIGNED' } };

hrMappingRouter.get('/', async (req, res) => {
  const [partners, employees, businessUnits, locations] = await Promise.all([
    prisma.user.findMany({
      where: partnerWhere,
      include: { designation: { select: { name: true } } },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    }),
    prisma.user.findMany({
      where: { AND: [notExited, employeeScopeWhere(req.user!)] },
      include: {
        department: { select: { name: true } },
        designation: { select: { name: true } },
        location: { select: { name: true } },
      },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    }),
    prisma.businessUnit.findMany({ select: { id: true, name: true } }),
    prisma.location.findMany({ select: { id: true, name: true } }),
  ]);
  const names = new Map([...businessUnits, ...locations].map((x) => [x.id, x.name]));

  const body: HrMappingBoard = {
    partners: partners.map((p) => ({
      id: p.id,
      name: fullName(p),
      employeeCode: p.employeeCode,
      designation: p.designation?.name ?? null,
      status: p.status,
      coverage: [...p.hrScopeBusinessUnitIds, ...p.hrScopeLocationIds].flatMap(
        (id) => names.get(id) ?? [],
      ),
    })),
    employees: employees.map((e) => ({
      id: e.id,
      name: fullName(e),
      employeeCode: e.employeeCode,
      status: e.status,
      department: e.department?.name ?? null,
      designation: e.designation?.name ?? null,
      location: e.location?.name ?? null,
      hrPartnerId: e.hrPartnerId,
    })),
  };
  res.json(body);
});

hrMappingRouter.put('/', async (req, res) => {
  const { employeeIds, hrPartnerId } = parse(hrMappingUpdateSchema, req.body);
  const ids = [...new Set(employeeIds)];

  const partner = hrPartnerId
    ? await prisma.user.findFirst({
        where: { id: hrPartnerId, ...partnerWhere },
        select: { id: true, firstName: true, lastName: true },
      })
    : null;
  if (hrPartnerId && !partner)
    throw badRequest('Pick someone with the HR Business Partner profile.');
  if (hrPartnerId && ids.includes(hrPartnerId))
    throw badRequest('An HR partner cannot be mapped to themselves.');

  const before = await prisma.user.findMany({
    where: { id: { in: ids }, AND: [employeeScopeWhere(req.user!)] },
    select: { id: true, email: true, hrPartnerId: true },
  });
  if (before.length !== ids.length)
    throw forbidden('Some of these employees are outside your access.');

  await prisma.user.updateMany({ where: { id: { in: ids } }, data: { hrPartnerId } });
  const target = partner ? fullName(partner) : 'no HR partner';
  await audit(req, {
    action: 'employee.hr_partner_changed',
    entityType: 'User',
    entityId: ids.length === 1 ? ids[0] : null,
    summary:
      ids.length === 1
        ? `Mapped ${before[0]!.email} to ${target}`
        : `Mapped ${ids.length} employees to ${target}`,
    before: before.map(({ id, hrPartnerId: h }) => ({ id, hrPartnerId: h })),
    after: { employeeIds: ids, hrPartnerId },
  });
  res.json({ updated: ids.length });
});
