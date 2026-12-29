/**
 * Botões do aviso de tamanho sumido (seção 7.2 do PROJETO.md). Tocar num
 * tamanho da página troca o sumido por ele; tocar em outro depois acrescenta
 * mais um. "Manter" só tira os botões: o tamanho segue vigiado e conta como
 * esgotado até voltar à página.
 */
import { getActiveAlert } from '../db/alerts';
import { changeSourceSize, getSource } from '../db/sources';
import { joinSizeLabels, sameSizeLabel, sizeLabelText, splitSizeLabel } from '../lib/size-label';
import type { CallbackAction } from './callbacks';
import type { InlineButton } from './client';
import { type BotContext, editButtons } from './context';
import type { BotUpdate } from './update';

export async function handleSizeCallback(
	update: Extract<BotUpdate, { kind: 'callback' }>,
	action: Extract<CallbackAction, { action: 'size' | 'keep' }>,
	ctx: BotContext,
	answer: (message?: string) => Promise<void>,
): Promise<void> {
	const { db, bot, checker, now } = ctx;
	// Uma visita em andamento gravaria o estado do tamanho antigo por cima da troca.
	if (action.action === 'size') await checker.visitSettled(action.sourceId);
	const source = await getSource(db, action.sourceId);
	if (!source) return answer('Essa fonte não existe mais.');
	// O aviso guarda quais tamanhos sumiram. Sem ele ativo (já trocado, ou o tamanho voltou), nada sai da fonte.
	const alert = await getActiveAlert(db, { subjectType: 'source', subjectId: source.id, type: 'size_missing' });
	const missing = alert?.value ? splitSizeLabel(alert.value) : [];

	if (action.action === 'keep') {
		await editButtons(bot, update.messageId, withoutSizeButtons(update.buttons));
		const kept = missing.length > 0 ? joinSizeLabels(missing) : source.sizeLabel;
		return answer(
			splitSizeLabel(kept).length === 1
				? `Certo: o ${sizeLabelText(kept)} continua vigiado e conta como esgotado até voltar à página.`
				: `Certo: os ${sizeLabelText(kept)} continuam vigiados e contam como esgotados até voltarem à página.`,
		);
	}

	const watched = splitSizeLabel(source.sizeLabel);
	if (watched.some((label) => sameSizeLabel(label, action.label))) return answer(`O tamanho ${action.label} já está sendo vigiado.`);
	const next = joinSizeLabels([...watched.filter((label) => !missing.some((m) => sameSizeLabel(m, label))), action.label]);
	await changeSourceSize(db, source, next, now);
	console.log({ message: 'tamanho trocado', sourceId: source.id });
	await editButtons(bot, update.messageId, markChosen(update.buttons, update.data));
	const article = splitSizeLabel(next).length === 1 ? 'o' : 'os';
	return answer(`Pronto: agora o robô vigia ${article} ${sizeLabelText(next)}. A próxima checagem sai em seguida, já com a troca.`);
}

function isSizeChoice(button: InlineButton): boolean {
	return 'callbackData' in button && (button.callbackData.startsWith('size:') || button.callbackData.startsWith('keep:'));
}

/** Tira os tamanhos e o "Manter", e as linhas que ficarem vazias. */
function withoutSizeButtons(buttons: InlineButton[][]): InlineButton[][] {
	return buttons.map((row) => row.filter((b) => !isSizeChoice(b))).filter((row) => row.length > 0);
}

/** Marca o tamanho tocado e tira o "Manter"; os outros tamanhos ficam, para acrescentar mais um. */
function markChosen(buttons: InlineButton[][], data: string): InlineButton[][] {
	return buttons
		.map((row) =>
			row
				.filter((b) => !('callbackData' in b && b.callbackData.startsWith('keep:')))
				.map((b) => ('callbackData' in b && b.callbackData === data ? { ...b, text: `✓ ${b.text}` } : b)),
		)
		.filter((row) => row.length > 0);
}
