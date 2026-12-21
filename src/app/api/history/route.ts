import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { getHistory } from '@/lib/history/reader';

export const dynamic = 'force-dynamic';

// Every closed cohort from the Channel Performance tracker — see
// src/lib/history/reader.ts. ?fresh=1 skips the hourly cache.
export async function GET(req: NextRequest) {
  const fresh = req.nextUrl.searchParams.get('fresh') === '1';
  const result = await getHistory({ fresh });
  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
}
