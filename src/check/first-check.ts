import { planSourceAlerts } from '../alerts/rules';
import type { AlertChanges } from '../db/alerts';
import type { SourceState } from '../db/types';
import { nextCheckAt } from '../scheduler/next-check';
import type { ProductSnapshot } from '../stores/types';
import { toSourceState } from './source-state';

/** O resultado da prévia do /add como a primeira checagem da fonte. */
export interface FirstCheck {
	state: SourceState;
	nextCheckAt: number;
	/** Alertas que já nascem ativos, para não saírem na checagem seguinte. */
	alerts: AlertChanges['open'];
	/** O preço já está no alvo. A mensagem do cadastro avisa, no lugar do alerta. */
	onTarget: boolean;
}

/**
 * A prévia vale como a primeira checagem: o cadastro grava o estado, o
 * snapshot e a próxima checagem, e a loja não recebe outra visita logo em
 * seguida. Segue a regra da primeira checagem do Cron: o estoque baixo abre
 * em silêncio, e só o preço-alvo avisaria.
 */
export function planFirstCheck(input: {
	snapshot: ProductSnapshot;
	sizeLabel: string;
	targetPriceCents: number | null;
	checkedAt: number;
	random: () => number;
	soldOutIntervalMs?: number;
	checkIntervalMs?: number;
}): FirstCheck {
	const state = toSourceState(input.snapshot, input.sizeLabel);
	const plan = planSourceAlerts({
		previous: null,
		current: state,
		targetPriceCents: input.targetPriceCents,
		history: { lowestPixCents: null, lowestCardCents: null, lastListPriceCents: null },
		active: new Set(),
	});
	return {
		state,
		nextCheckAt: nextCheckAt({ outcome: 'ok', state }, input.checkedAt, input.random, input.soldOutIntervalMs, input.checkIntervalMs),
		alerts: plan.open,
		onTarget: plan.notify.some((t) => t.type === 'target_price'),
	};
}
