/**
 * O painel do /lista: uma mensagem só, com uma página de produtos e o cartão
 * de cada um. Todo toque edita a própria mensagem e relê o banco, então uma
 * mensagem antiga (ou fixada no chat) mostra o estado de agora.
 */
import { clearPendingAction } from '../db/pending';
import { deleteProduct, getProduct, setProductActive } from '../db/products';
import type { CallbackAction } from './callbacks';
import { askSizes } from './change-sizes';
import { type BotContext, editTextOrSend, sendAll } from './context';
import { checkProduct, loadHistories, loadProductViews, loadStatus } from './product-actions';
import { askTarget } from './target-price';
import type { BotUpdate } from './update';
import { listPageMessage, panelCardMessage, panelHistoryMessage, panelRemoveMessage } from './views/panel';
import type { SourceCheck } from './views/product';

type Answer = (message?: string) => Promise<void>;
type CallbackUpdate = Extract<BotUpdate, { kind: 'callback' }>;
type PanelAction = Extract<CallbackAction, { action: 'panel' | 'panel_list' }>;

export async function handlePanelCallback(update: CallbackUpdate, action: PanelAction, ctx: BotContext, answer: Answer): Promise<void> {
	const { db, bot, now } = ctx;
	const show = async (page: number) => editTextOrSend(bot, update.messageId, listPageMessage(await loadProductViews(db), page, now));
	if (action.action === 'panel_list') {
		await show(action.page);
		return answer();
	}

	const { page } = action;
	const product = await getProduct(db, action.productId);
	if (!product) {
		await show(page);
		return answer('Esse produto não existe mais.');
	}
	const card = async (checks?: readonly SourceCheck[]) => {
		const { view, alerts } = await loadStatus(db, product);
		await editTextOrSend(bot, update.messageId, panelCardMessage(view, alerts, page, now, checks));
	};

	switch (action.view) {
		case 'card':
			await card();
			return answer();
		case 'check': {
			// Responde ao toque antes: a checagem leva uns segundos, e o botão ficaria girando.
			await answer('Checando...');
			// O resultado vai no topo do cartão: sem ele, um Checar sem mudança parecia não ter feito nada.
			return card(await checkProduct(product, ctx));
		}
		case 'history':
			await editTextOrSend(bot, update.messageId, panelHistoryMessage(product, await loadHistories(db, product, now), page));
			return answer();
		case 'target':
		case 'sizes': {
			await answer();
			// Como num comando, a pergunta anterior acaba aqui: sem isso, o texto seguinte responderia a ela.
			await clearPendingAction(db, ctx.chatId, now);
			// Em mensagem nova: a resposta escrita fica logo abaixo da pergunta, e o cartão continua no lugar.
			return sendAll(bot, [await (action.view === 'target' ? askTarget : askSizes)(product, ctx)]);
		}
		case 'toggle':
			await setProductActive(db, product.id, !product.active, now);
			product.active = !product.active;
			await card();
			return answer(`${product.active ? 'Retomado' : 'Pausado'}: ${product.name}`);
		case 'remove':
			await editTextOrSend(bot, update.messageId, panelRemoveMessage(product, page));
			return answer();
		case 'confirm_remove':
			await deleteProduct(db, product.id);
			await show(page);
			return answer(`Removido: #${product.id} ${product.name}`);
	}
}
