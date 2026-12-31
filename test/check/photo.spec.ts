import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { checkSource } from '../../src/check/check-source';
import { findPhoto } from '../../src/check/photo';
import { getSource } from '../../src/db/sources';
import { FetchError, type PageFetcher, type PhotoProbe } from '../../src/fetcher';
import { nuvemshop } from '../../src/stores/nuvemshop';
import { uoou } from '../../src/stores/uoou';
import type { TelegramMessage } from '../../src/telegram/client';
import { NOW, createProduct, createSource, createStore } from '../db/helpers';
import productBody from '../fixtures/nuvemshop-produto.html?raw';

const HOUR = 60 * 60 * 1000;
const BASE = 'https://acdn-us.mitiendanube.com/stores/000/000/000/products/produto-teste-640-0';

/** CDN falsa com estas fotos; guarda o que foi perguntado. */
function cdn(...photos: string[]) {
	const asked: string[] = [];
	const exists: PhotoProbe = async (url) => {
		asked.push(url);
		return photos.includes(url);
	};
	return { asked, exists };
}

const down: PhotoProbe = async () => {
	throw new FetchError('timeout', 'sem resposta em 5000 ms');
};

describe('findPhoto', () => {
	const PAGE = `${BASE}.webp`;
	const JPG = `${BASE}.jpg`;
	const PNG = `${BASE}.png`;

	it('foto nova: usa a .jpg se houver, senão a .png, senão a da página', async () => {
		const jpg = cdn(JPG, PNG);
		expect(await findPhoto(PAGE, nuvemshop, jpg.exists)).toEqual({ url: JPG, pageUrl: PAGE });
		expect(jpg.asked).toEqual([JPG]);
		const png = cdn(PNG);
		expect(await findPhoto(PAGE, nuvemshop, png.exists)).toEqual({ url: PNG, pageUrl: PAGE });
		expect(png.asked).toEqual([JPG, PNG]);
		expect(await findPhoto(PAGE, nuvemshop, cdn().exists)).toEqual({ url: PAGE, pageUrl: PAGE });
	});

	it('a mesma foto não é procurada de novo, mesmo que não haja outra', async () => {
		const { asked, exists } = cdn(JPG);
		expect(await findPhoto(PAGE, nuvemshop, exists, { imageUrl: JPG, imagePageUrl: PAGE })).toEqual({ url: JPG, pageUrl: PAGE });
		expect(await findPhoto(PAGE, nuvemshop, exists, { imageUrl: PAGE, imagePageUrl: PAGE })).toEqual({ url: PAGE, pageUrl: PAGE });
		expect(asked).toEqual([]);
	});

	it('a loja trocou a foto: procura a nova', async () => {
		const known = { imageUrl: `${BASE}-antiga.jpg`, imagePageUrl: `${BASE}-antiga.webp` };
		expect(await findPhoto(PAGE, nuvemshop, cdn(JPG).exists, known)).toEqual({ url: JPG, pageUrl: PAGE });
	});

	it('sem resposta da CDN, vale a foto da página e a busca fica para a próxima checagem', async () => {
		expect(await findPhoto(PAGE, nuvemshop, down)).toEqual({ url: PAGE, pageUrl: null });
	});

	it('um erro que não é de rede sobe', async () => {
		const bug: PhotoProbe = async () => {
			throw new TypeError('bug');
		};
		await expect(findPhoto(PAGE, nuvemshop, bug)).rejects.toThrow('bug');
	});

	it('módulo sem outro formato, ou foto que já serve: não pergunta nada', async () => {
		const { asked, exists } = cdn();
		expect(await findPhoto(PAGE, uoou, exists)).toEqual({ url: PAGE, pageUrl: null });
		expect(await findPhoto(JPG, nuvemshop, exists)).toEqual({ url: JPG, pageUrl: null });
		expect(asked).toEqual([]);
	});
});

describe('checkSource: foto da Nuvemshop', () => {
	/** A peça com preço-alvo já atingido: a primeira checagem avisa. */
	async function setup() {
		const store = await createStore(env.DB, { domain: 'loja.example', adapterId: 'nuvemshop', name: 'Loja Exemplo' }, NOW);
		const product = await createProduct(env.DB, { name: 'Peça de teste', desiredSize: 'G', targetPriceCents: 30000 }, NOW);
		const target = { productId: product.id, storeId: store.id, url: 'https://loja.example/produtos/peca', sizeLabel: 'G' };
		return createSource(env.DB, target, NOW);
	}
	const fetcher: PageFetcher = async (url) => ({
		requestedUrl: url,
		finalUrl: url,
		status: 200,
		headers: new Headers(),
		html: productBody,
	});

	it('o alerta e a fonte já saem com a foto encontrada, e a checagem seguinte não pergunta de novo', async () => {
		const source = await setup();
		const { asked, exists } = cdn(`${BASE}.png`);
		const sent: TelegramMessage[] = [];
		const deps = { fetcher, random: () => 0.5, photoExists: exists, notify: async (m: TelegramMessage) => void sent.push(m) };
		await checkSource(env.DB, source.id, NOW, deps);
		expect(sent.map((m) => m.photoUrl)).toEqual([`${BASE}.png`]);
		expect(asked).toHaveLength(2);

		await checkSource(env.DB, source.id, NOW + HOUR, deps);
		expect(asked).toHaveLength(2);
		expect(await getSource(env.DB, source.id)).toMatchObject({ imageUrl: `${BASE}.png`, imagePageUrl: `${BASE}.webp` });
	});

	it('CDN fora do ar: a checagem segue com a .webp, e a próxima procura de novo', async () => {
		const source = await setup();
		const report = await checkSource(env.DB, source.id, NOW, { fetcher, random: () => 0.5, photoExists: down });
		expect(report.outcome).toBe('ok');
		expect(await getSource(env.DB, source.id)).toMatchObject({ imageUrl: `${BASE}.webp`, imagePageUrl: null });

		await checkSource(env.DB, source.id, NOW + HOUR, { fetcher, random: () => 0.5, photoExists: cdn(`${BASE}.jpg`).exists });
		expect(await getSource(env.DB, source.id)).toMatchObject({ imageUrl: `${BASE}.jpg`, imagePageUrl: `${BASE}.webp` });
	});
});
