import type { SourceWithStore } from '../../src/db/sources';
import type { Product, Snapshot } from '../../src/db/types';
import { NOW } from '../db/helpers';

export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export function product(overrides: Partial<Product> = {}): Product {
	return { id: 1, name: 'Calça', desiredSize: '42', targetPriceCents: null, active: true, createdAt: NOW - 30 * DAY, ...overrides };
}

/** Fonte em dia: checada há 10 min, próxima em 20 min, loja aberta. */
export function source(overrides: Partial<SourceWithStore> = {}): SourceWithStore {
	return {
		id: 1,
		productId: 1,
		storeId: 1,
		url: 'https://loja.example/p/calca',
		sizeLabel: '42',
		active: true,
		nextCheckAt: NOW + 20 * MINUTE,
		lastCheckedAt: NOW - 10 * MINUTE,
		failCount: 0,
		lastOutcome: 'ok',
		lastError: null,
		priceCents: 20000,
		pixPriceCents: 19000,
		listPriceCents: null,
		available: true,
		stock: null,
		imageUrl: null,
		imagePageUrl: null,
		pageAt: null,
		notifyAttempts: 0,
		pendingAlert: null,
		lostAlert: null,
		sizeMissingSince: null,
		suspectCount: 0,
		suspectVariantIds: null,
		jumpSeenAt: null,
		jumpSeenValue: null,
		anchorPixCents: null,
		anchorCardCents: null,
		mySizes: null,
		createdAt: NOW - 30 * DAY,
		store: {
			id: 1,
			name: 'Loja A',
			domain: 'loja.example',
			status: 'open',
			statusSince: NOW - 30 * DAY,
			nextCheckAt: null,
			blockStreak: 0,
			blockedUntil: null,
			lastReadAt: null,
			lastCheckedAt: null,
			homeCheckedAt: null,
			errorStreak: 0,
		},
		...overrides,
	};
}

export function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
	return {
		id: 1,
		sourceId: 1,
		checkedAt: NOW - 8 * DAY,
		priceCents: 20000,
		pixPriceCents: 19000,
		listPriceCents: null,
		available: true,
		stock: null,
		sizes: [],
		...overrides,
	};
}
