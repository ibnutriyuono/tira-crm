import { NextResponse } from 'next/server';
import { isResponse, requireUser } from '@/lib/api-helpers';
import { HANDOVER_REASONS, HANDOVER_ROLES } from '@/lib/handover';
import { executeHandover, fromCandidates, listHandovers, type ExecuteInput } from '@/lib/handover-server';

/**
 * Serah terima Sales.
 *   GET  → { handovers, candidates, canManage }  (riwayat yang terlihat user + Sales yang bisa diserahterimakan)
 *   POST → proses serah terima (lihat ExecuteInput di lib/handover-server.ts)
 */
export async function GET() {
  const user = await requireUser();
  if (isResponse(user)) return user;
  const canManage = HANDOVER_ROLES.includes(user.role);
  const [handovers, candidates] = await Promise.all([listHandovers(user), canManage ? fromCandidates(user) : Promise.resolve([])]);
  return NextResponse.json({ handovers, candidates, canManage });
}

export async function POST(req: Request) {
  const user = await requireUser();
  if (isResponse(user)) return user;
  if (!HANDOVER_ROLES.includes(user.role)) return NextResponse.json({ error: 'Hanya BM, RM, GM, VP atau Admin yang bisa memproses serah terima.' }, { status: 403 });
  const b = await req.json().catch(() => null);
  if (!b || typeof b.fromUserId !== 'string') return NextResponse.json({ error: 'Pilih Sales yang diserahterimakan.' }, { status: 400 });
  const input: ExecuteInput = {
    fromUserId: b.fromUserId,
    reason: HANDOVER_REASONS.some((r) => r.key === b.reason) ? b.reason : 'rotasi',
    note: String(b.note || ''),
    effectiveDate: String(b.effectiveDate || ''),
    accountAction: b.accountAction === 'jeda' ? 'jeda' : 'tetap',
    targetMode: b.targetMode === 'pindah' ? 'pindah' : 'tetap',
    assign: b.assign && typeof b.assign === 'object' ? b.assign : {},
    kam: b.kam && typeof b.kam === 'object' ? b.kam : {},
    givenTo: typeof b.givenTo === 'string' && b.givenTo ? b.givenTo : undefined,
  };
  const res = await executeHandover(user, input);
  if ('error' in res) return NextResponse.json({ error: res.error }, { status: res.status });
  return NextResponse.json(res);
}
