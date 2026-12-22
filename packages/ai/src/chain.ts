import type { AiPolicyData } from '@omni/db';
import { INTERACTIVE_PURPOSES, type Actor, type Purpose, type ResolvedSource } from './types.ts';

export interface SourceState {
  circuitOpen: boolean;
  budgetExceeded: boolean;
  /** Connector langganan resmi lolos gerbang kepatuhan ADR-0014 */
  complianceOk?: boolean;
}

export interface CandidateSource extends ResolvedSource {
  enabled: boolean;
  disabledByAdmin: boolean;
}

/**
 * Bentuk rantai sumber sesuai ADR-0009 (fungsi murni — diuji tanpa DB):
 *  - workspace  : hanya sumber workspace
 *  - individual : request milik user → hanya sumber pribadinya (tanpa fallback); system → workspace
 *  - hybrid     : sumber pribadi user lalu sumber workspace
 *  - embed      : selalu workspace (ADR-0012)
 * Tidak pernah memakai sumber pribadi user lain, dan tidak pernah fallback dari workspace ke sumber pribadi.
 */
export function buildChain(
  all: CandidateSource[],
  policy: Pick<AiPolicyData, 'routingMode' | 'allowedSourceTypes'>,
  purpose: Purpose,
  actor: Actor,
  state: (s: CandidateSource) => SourceState,
): CandidateSource[] {
  const eligible = (s: CandidateSource) => {
    if (!s.enabled || s.disabledByAdmin) return false;
    if (!s.purposes.includes(purpose)) return false;
    if (!policy.allowedSourceTypes.includes(s.sourceType)) return false;
    const st = state(s);
    if (st.circuitOpen || st.budgetExceeded) return false;
    if (s.sourceType === 'official_subscription') {
      // ADR-0014 §3: hanya interaktif, hanya oleh pemiliknya sendiri, hanya bila lolos gerbang
      if (!st.complianceOk) return false;
      if (!INTERACTIVE_PURPOSES.includes(purpose)) return false;
      if (actor.type !== 'user' || s.ownerUserId !== actor.userId) return false;
    }
    return true;
  };
  const byPriority = (a: CandidateSource, b: CandidateSource) => a.priority - b.priority;
  const ws = all.filter((s) => s.ownerUserId === null && s.sourceType !== 'official_subscription' && eligible(s)).sort(byPriority);
  if (policy.routingMode === 'workspace' || actor.type === 'system' || purpose === 'embed' || purpose === 'health_check') return ws;
  const mine = all.filter((s) => s.ownerUserId === actor.userId && eligible(s)).sort(byPriority);
  if (policy.routingMode === 'individual') return mine;
  return [...mine, ...ws];
}
