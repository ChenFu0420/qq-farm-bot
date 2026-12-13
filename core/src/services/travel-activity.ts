import travelBundle from '../activity-data/travel-202612.json';

export {};

const { sendMsgAsync } = require('../utils/network');
const { types } = require('../utils/proto');
const { getServerTimeSec, log, logWarn, toNum } = require('../utils/utils');
const { getItemById, getItemImageById } = require('../config/gameConfig');
const warehouse = require('./warehouse');
const { recordOperation } = require('./stats');

const DEFAULT_PASS_ACTIVITY_ID = travelBundle.battlePass.activityId;
const PASS_CLIENT_ID = travelBundle.battlePass.clientId;
const PASS_TYPE_TRAVEL = travelBundle.battlePass.passType;

const CMD_GROWTH_FUND_CLAIM = 76;
const CMD_GROWTH_FUND_BUY_EXP = 100;

const BR_TAG_RE = /<br\s*\/?>/gi;
const HTML_TAG_RE = /<[^>]+>/g;
const LINE_SPLIT_RE = /\r?\n/;
const POSITIVE_INT_RE = /^[1-9]\d*$/;

// 静态索引缓存
const CITY_MAP = new Map<number, any>(travelBundle.travel.cities.map((c: any) => [c.cityId, c]));
const DOG_MAP = new Map<number, any>(travelBundle.travel.dogs.map((d: any) => [d.dogId, d]));
const LETTER_MAP = new Map<number, any>(travelBundle.travel.letters.map((l: any) => [l.letterId, l]));
const SKILL_MAP = new Map<number, any>(travelBundle.travel.skills.map((s: any) => [s.skillId, s]));
const CARD_MAP = new Map<number, any>(travelBundle.cardBook.cards.map((c: any) => [c.id, c]));

// 单 Worker 串行写队列，避免对游戏网关产生并发冲突
let mutationTail: Promise<any> = Promise.resolve();
let lastDispatchSkipKey = '';
const FOOD_ID_SET = new Set<number>(travelBundle.travel.foods.map((f: any) => f.foodId));
const TRAVEL_DOG_ID_SET = new Set<number>(travelBundle.travel.dogs.map((d: any) => d.dogId));

function fail(code: string, message: string): never {
    throw Object.assign(new Error(message), { code });
}

function positiveInt(value: unknown, code: string, label: string): number {
    const text = String(value ?? '').trim();
    if (!POSITIVE_INT_RE.test(text)) fail(code, `${label}必须是正整数`);
    const parsed = Number(text);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) fail(code, `${label}超出有效范围`);
    return parsed;
}

function itemDto(idInput: any, countInput: any = 0): any {
    const id = Math.max(0, toNum(idInput));
    const info = id > 0 ? getItemById(id) : null;
    return {
        id,
        count: Math.max(0, toNum(countInput)),
        name: info?.name || (id > 0 ? `物品 #${id}` : '未知物品'),
        image: id > 0 ? getItemImageById(id) : '',
        rarity: Number(info?.rarity) || 0,
        desc: info?.desc || '',
    };
}

function rewardItemDto(item: any): any {
    return itemDto(item?.id ?? item?.item_id, item?.count);
}

function parseRules(descText: unknown): string[] {
    const raw = String(descText || '').trim();
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        const list = parsed?.tips?.txt;
        if (Array.isArray(list)) {
            return list
                .map((line: unknown) => String(line || '').replace(BR_TAG_RE, '\n').replace(HTML_TAG_RE, '').trim())
                .flatMap((line: string) => line.split(LINE_SPLIT_RE))
                .map((line: string) => line.trim())
                .filter(Boolean);
        }
    } catch {
        // 非 JSON 描述时按普通文本分行解析
    }
    return raw
        .replace(BR_TAG_RE, '\n')
        .replace(HTML_TAG_RE, '')
        .split(LINE_SPLIT_RE)
        .map(line => line.trim())
        .filter(Boolean);
}

function findTravelBattlePassEntry(reply: any): { groupHead: any; entry: any } | null {
    for (const group of reply?.groups || []) {
        for (const child of group?.children || []) {
            const cid = String(child?.head?.id || '');
            const clientId = toNum(child?.head?.client_id);
            const passType = toNum(child?.growth_fund?.pass_type);
            if (cid === DEFAULT_PASS_ACTIVITY_ID || clientId === PASS_CLIENT_ID || passType === PASS_TYPE_TRAVEL) {
                return { groupHead: group.head, entry: child };
            }
        }
    }
    return null;
}

async function fetchBattlePassDto(nowSec: number): Promise<any | null> {
    try {
        const body = types.ActivityListRequest.encode({ game_scene_id: 1 }).finish();
        const response = await sendMsgAsync('gamepb.activitypb.ActivityService', 'List', body);
        const decoded = types.GrowthFundListReply.decode(response.body);
        const found = findTravelBattlePassEntry(decoded);
        if (!found?.entry?.head) return null;

        const { groupHead, entry } = found;
        const head = entry.head;
        const gf = entry.growth_fund || {};
        const startTimeSec = toNum(head.start_time || groupHead?.start_time);
        const endTimeSec = toNum(head.end_time || groupHead?.end_time);
        const status = toNum(head.status);
        const active = (status === 1 || status === 3)
            && (startTimeSec <= 0 || nowSec >= startTimeSec)
            && (endTimeSec <= 0 || nowSec < endTimeSec);

        const staticTierMap = new Map<number, any>(travelBundle.battlePass.tiers.map((t: any) => [t.tierId, t]));
        const rawTiers = Array.isArray(gf.tiers) ? gf.tiers : [];
        const tiers = rawTiers.map((t: any) => {
            const tierId = toNum(t.tier_id);
            const staticTier = staticTierMap.get(tierId);
            const state = toNum(t.state);
            const freeClaimed = t.free_claimed === true;
            const paidClaimed = t.paid_claimed === true;
            const unlockedPaid = gf.unlocked === true;
            const freeRewards = (t.free_reward && t.free_reward.length > 0)
                ? t.free_reward.map(rewardItemDto)
                : (staticTier?.freeRewards || []).map(rewardItemDto);
            const paidRewards = (t.reward && t.reward.length > 0)
                ? t.reward.map(rewardItemDto)
                : (staticTier?.paidRewards || []).map(rewardItemDto);
            const conditions = (t.conditions || []).map((c: any) => ({
                type: String(c.type || ''),
                currentValue: Math.max(0, toNum(c.current_value)),
                targetValue: Math.max(0, toNum(c.target_value)),
                reached: c.reached === true,
            }));
            const needScore = conditions[0]?.targetValue || staticTier?.needScore || 0;
            const reached = state >= 2 || conditions.every((c: any) => c.reached);
            const canClaimFree = active && reached && !freeClaimed && freeRewards.length > 0;
            const canClaimPaid = active && reached && unlockedPaid && !paidClaimed && paidRewards.length > 0;
            return {
                tierId,
                needScore,
                state,
                reached,
                freeClaimed,
                paidClaimed,
                canClaim: canClaimFree || canClaimPaid,
                freeRewards,
                paidRewards,
            };
        }).sort((a: any, b: any) => a.tierId - b.tierId);

        const claimableCount = tiers.filter((t: any) => t.canClaim).length;
        const score = Math.max(0, toNum(gf.score));
        const level = Math.max(0, toNum(gf.level));
        const nextTier = tiers.find((t: any) => !t.reached) || null;
        return {
            groupId: String(head.group_id || groupHead?.id || ''),
            activityId: String(head.id || DEFAULT_PASS_ACTIVITY_ID),
            title: String(head.name || groupHead?.name || '川蜀纪行'),
            startTime: startTimeSec * 1000,
            endTime: endTimeSec * 1000,
            status,
            active,
            unlocked: gf.unlocked === true,
            level,
            score,
            nextNeedScore: nextTier ? nextTier.needScore : (tiers.at(-1)?.needScore || 0),
            maxLevel: tiers.length || travelBundle.battlePass.tiers.length,
            expPerDiamond: Math.max(1, toNum(gf.exp_per_diamond) || travelBundle.battlePass.expPerDiamond),
            scoreItem: itemDto(toNum(gf.score_item_id) || travelBundle.battlePass.scoreItemId, score),
            claimableCount,
            canClaimAll: active && claimableCount > 0,
            rules: parseRules(head.desc || groupHead?.desc),
            tiers,
        };
    } catch {
        return null;
    }
}

async function readTravelBagCounts(): Promise<{ coin: number; fragment: number; exp: number; bagMap: Map<number, number> }> {
    const bagMap = new Map<number, number>();
    try {
        const bagReply = await warehouse.getBag();
        const items = warehouse.getBagItems(bagReply);
        for (const it of items) {
            const id = toNum(it?.id);
            const count = Math.max(0, toNum(it?.count));
            if (id > 0 && count > 0) {
                bagMap.set(id, (bagMap.get(id) || 0) + count);
            }
        }
    } catch {
        // 背包查询失败时回退 0
    }
    return {
        coin: bagMap.get(travelBundle.battlePass.coinItemId) || 0,
        fragment: bagMap.get(travelBundle.battlePass.fragmentItemId) || 0,
        exp: bagMap.get(travelBundle.battlePass.scoreItemId) || 0,
        bagMap,
    };
}

function formatSettleView(settle: any): any | null {
    if (!settle) return null;
    const rewardGroups = (settle.rewards || []).map((group: any) => ({
        type: toNum(group.type),
        items: (group.items || []).map((ri: any) => ({
            ...rewardItemDto(ri.item),
            isNew: ri.is_new === true,
        })),
    }));
    const flatRewards = rewardGroups.flatMap((g: any) => g.items);
    const cityIds = (settle.city_ids || []).map((id: any) => toNum(id)).filter((id: number) => id > 0);
    const hiddenCityIds = (settle.hidden_city_ids || []).map((id: any) => toNum(id)).filter((id: number) => id > 0);
    if (flatRewards.length === 0 && cityIds.length === 0 && hiddenCityIds.length === 0 && (settle.event_id || []).length === 0) {
        return null;
    }
    return {
        cityIds,
        cityNames: cityIds.map((id: number) => CITY_MAP.get(id)?.name || `城市 #${id}`),
        hiddenCityIds,
        hiddenCityNames: hiddenCityIds.map((id: number) => CITY_MAP.get(id)?.name || `隐藏城市 #${id}`),
        eventIds: (settle.event_id || []).map((id: any) => toNum(id)),
        partnerGid: String(toNum(settle.partner_gid) || ''),
        rewards: flatRewards,
    };
}

async function fetchOwnedTravelDogIds(): Promise<number[]> {
    try {
        if (!types.GetDogInfoRequest || !types.GetDogInfoReply) return [];
        const body = types.GetDogInfoRequest.encode(types.GetDogInfoRequest.create({})).finish();
        const res = await sendMsgAsync('gamepb.dogpb.DogService', 'GetDogInfo', body);
        const reply = types.GetDogInfoReply.decode(res.body);
        const currentDogId = Math.max(0, toNum(reply?.current_dog_id ?? reply?.currentDogId));
        const ordered: number[] = [];
        if (currentDogId > 0 && TRAVEL_DOG_ID_SET.has(currentDogId)) {
            ordered.push(currentDogId);
        }
        for (const raw of reply?.dogs || []) {
            const id = Math.max(0, toNum(raw?.id));
            const owned = toNum(raw?.owned ?? raw?.field_7) === 1 || id === currentDogId;
            if (owned && id > 0 && TRAVEL_DOG_ID_SET.has(id) && !ordered.includes(id)) {
                ordered.push(id);
            }
        }
        return ordered;
    } catch {
        return [];
    }
}

function formatTravelSummaryDto(
    summary: any,
    citiesRaw: any[],
    bagMap: Map<number, number>,
    nowSec: number,
    ownedDogIds: number[] = [],
): any {
    const profile = summary?.travel_profile || {};
    const level = Math.max(1, toNum(profile.level) || 1);
    const exp = Math.max(0, toNum(profile.exp));
    const nextLevelCfg = travelBundle.travel.levels.find((l: any) => l.level === level + 1)
        || travelBundle.travel.levels.at(-1);

    const state = summary?.travel_state || {};
    const phaseMap = new Map<number, number>();
    for (const entry of state.phase || []) {
        const id = toNum(entry?.dog_id);
        if (id > 0) phaseMap.set(id, toNum(entry?.phase));
    }
    const fatigueMap = new Map<number, number>();
    for (const entry of state.fatigue_until || []) {
        const id = toNum(entry?.dog_id);
        if (id > 0) fatigueMap.set(id, Math.max(0, toNum(entry?.fatigue_until)));
    }
    const dogIds = new Set<number>([
        ...ownedDogIds,
        ...phaseMap.keys(),
        ...fatigueMap.keys(),
    ]);
    if (dogIds.size === 0 && travelBundle.travel.dogs.length > 0) {
        dogIds.add(travelBundle.travel.dogs[0].dogId);
    }

    const dogs = Array.from(dogIds, (dogId) => {
        const phase = phaseMap.get(dogId) ?? 0;
        const fatigueUntilSec = fatigueMap.get(dogId) ?? 0;
        const cfg = DOG_MAP.get(dogId);
        const dogItem = getItemById(dogId);
        return {
            dogId,
            name: dogItem?.name || `萌宠 #${dogId}`,
            phase, // 0=在家, 1=准备中, 2=游历中, 3=待结算
            phaseText: phase === 3 ? '待结算收获' : phase === 2 ? '游历中' : phase === 1 ? '行囊准备中' : '在家空闲',
            fatigueUntil: fatigueUntilSec * 1000,
            fatigued: fatigueUntilSec > nowSec,
            speed: cfg?.speed || 100,
            skills: (cfg?.skillIds || []).map((sid: number) => SKILL_MAP.get(sid)).filter(Boolean),
        };
    });

    const summaryItemsMap = new Map<number, number>();
    for (const it of summary?.items || []) {
        const id = toNum(it?.id);
        const count = Math.max(0, toNum(it?.count));
        if (id > 0) summaryItemsMap.set(id, count);
    }

    const foods = travelBundle.travel.foods.map((f: any) => {
        const count = summaryItemsMap.get(f.foodId) ?? bagMap.get(f.foodId) ?? 0;
        return {
            ...itemDto(f.foodId, count),
            placeMax: f.placeMax,
            requiredLevel: f.level,
            travelMinutes: f.travelMinutes,
            tag: f.tag,
        };
    });

    const toys = travelBundle.travel.toys.map((t: any) => {
        const count = summaryItemsMap.get(t.toyId) ?? bagMap.get(t.toyId) ?? 0;
        return {
            ...itemDto(t.toyId, count),
            toyType: t.toyType,
            effectDesc: t.desc,
        };
    });

    const letters = (summary?.letters || []).map((l: any) => {
        const cfg = LETTER_MAP.get(toNum(l.letter_cfg_id));
        const rewards = (l.items && l.items.length > 0)
            ? l.items.map(rewardItemDto)
            : (cfg?.rewards || []).map(rewardItemDto);
        return {
            uid: String(toNum(l.uid)),
            letterCfgId: toNum(l.letter_cfg_id),
            content: cfg?.content || '萌宠寄来了一封旅途明信片信件',
            createdAt: toNum(l.created_at) * 1000,
            dogId: toNum(l.dog_id),
            rewards,
        };
    });

    const goods = (summary?.goods_list || []).map((g: any) => {
        const id = toNum(g.id);
        const itemId = toNum(g.item_id);
        const itemCount = Math.max(1, toNum(g.item_count) || 1);
        const price = Math.max(0, toNum(g.price));
        const limitCount = Math.max(0, toNum(g.limit_count));
        const boughtNum = Math.max(0, toNum(g.bought_num));
        const remaining = limitCount > 0 ? Math.max(0, limitCount - boughtNum) : null;
        return {
            goodsId: id,
            item: itemDto(itemId, itemCount),
            price,
            limitCount,
            boughtNum,
            remaining,
            unlocked: g.unlocked !== false,
            soldOut: remaining !== null && remaining <= 0,
        };
    });

    const cityStateMap = new Map<number, any>();
    for (const c of citiesRaw || []) {
        cityStateMap.set(toNum(c.city_id), c);
    }
    const cities = travelBundle.travel.cities.map((c: any) => {
        const live = cityStateMap.get(c.cityId);
        const visitCount = Math.max(0, toNum(live?.visit_count));
        const activatedCardIds = (live?.activated_card_ids || []).map((id: any) => toNum(id));
        return {
            cityId: c.cityId,
            name: c.name,
            desc: c.desc,
            isHidden: c.isHidden,
            visited: visitCount > 0,
            visitCount,
            visitedAt: toNum(live?.visited_at) * 1000,
            activatedCount: activatedCardIds.length,
            totalCards: c.cardIds.length,
        };
    });

    const pendingSettle = formatSettleView(summary?.pending);
    const hasPendingPhase = dogs.some((d: any) => d.phase === 3);
    const hasActiveTrip = dogs.some((d: any) => d.phase === 1 || d.phase === 2 || d.phase === 3);
    const initialPending = summary?.initial_item?.pending === true;
    const initialItems = (summary?.initial_item?.items || []).map(rewardItemDto);

    return {
        unlocked: true,
        profile: {
            level,
            exp,
            nextLevelExp: nextLevelCfg?.exp || 0,
        },
        tripId: String(toNum(summary?.trip_id) || ''),
        prepareStartAt: toNum(state.prepare_start_s) * 1000,
        prepareEndAt: toNum(state.prepare_end_s) * 1000,
        travelStartAt: toNum(state.travel_start_s) * 1000,
        travelEndAt: toNum(state.travel_end_s) * 1000,
        luggage: {
            food: summary?.luggage?.food && toNum(summary.luggage.food.id) > 0 ? rewardItemDto(summary.luggage.food) : null,
            toy: summary?.luggage?.toy && toNum(summary.luggage.toy.id) > 0 ? rewardItemDto(summary.luggage.toy) : null,
        },
        partner: summary?.partner && toNum(summary.partner.gid) > 0 ? {
            gid: String(toNum(summary.partner.gid)),
            name: String(summary.partner.name || ''),
            avatar: String(summary.partner.avatar || ''),
            role: toNum(summary.partner.role),
        } : null,
        dogs,
        foods,
        toys,
        goods,
        cities,
        letters,
        initialItem: {
            pending: initialPending,
            items: initialItems,
        },
        pendingSettle,
        canClaimSettle: !!pendingSettle || hasPendingPhase,
        canStartTravel: !pendingSettle && !hasActiveTrip && dogs.some((d: any) => d.phase === 0 && !d.fatigued),
    };
}

async function fetchCardBookDto(fragmentCount: number, includeInbox: boolean): Promise<any> {
    const defaultBookId = Number(travelBundle.cardBook.books[0]?.bookId || 1);
    try {
        // 官方客户端固定传 category_id=1（旅行明信片图册分类），book_id=0 表示拉取全部分册
        const reqBuf = types.CardBookGetCardBookRequest.encode({ category_id: 1, book_id: 0 }).finish();
        const res = await sendMsgAsync('gamepb.cardbookpb.CardBookService', 'GetCardBook', reqBuf);
        const reply = types.CardBookGetCardBookReply.decode(res.body);

        const ownedMap = new Map<number, any>();
        for (const c of reply.cards || []) {
            ownedMap.set(toNum(c.card_id), c);
        }
        const bookStateMap = new Map<number, Set<number>>();
        for (const b of reply.books || []) {
            bookStateMap.set(toNum(b.book_id), new Set((b.claimed_reward_ids || []).map((id: any) => toNum(id))));
        }

        const cards = travelBundle.cardBook.cards.map((cfg: any) => {
            const live = ownedMap.get(cfg.id);
            const count = Math.max(0, toNum(live?.count));
            const owned = count > 0 || toNum(live?.first_acquired_at) > 0;
            return {
                id: cfg.id,
                bookId: cfg.bookId,
                name: cfg.name,
                desc: cfg.desc,
                starLevel: cfg.starLevel,
                unlockFragmentCost: cfg.unlockFragmentCost,
                canExchange: cfg.canExchange,
                owned,
                count,
                isNew: live?.is_new === true,
                canUnlockByFragment: !owned && cfg.unlockFragmentCost > 0 && fragmentCount >= cfg.unlockFragmentCost,
            };
        });

        const uniqueOwnedCount = cards.filter((c: any) => c.owned).length;
        const claimedSet = bookStateMap.get(defaultBookId) || new Set<number>();
        const progressRewards = travelBundle.cardBook.progressRewards.map((r: any) => {
            const claimed = claimedSet.has(r.id);
            const reached = uniqueOwnedCount >= r.requiredCount;
            return {
                id: r.id,
                bookId: r.bookId,
                requiredCount: r.requiredCount,
                rewards: r.rewards.map(rewardItemDto),
                reached,
                claimed,
                canClaim: reached && !claimed,
            };
        });

        let dailyGiftRemaining = travelBundle.cardBook.dailyGiftLimit;
        let dailyRequestRemaining = travelBundle.cardBook.dailyRequestLimit;
        try {
            const qRes = await sendMsgAsync('gamepb.cardbookpb.CardBookService', 'GetDailyQuota', types.CardBookGetDailyQuotaRequest.encode({}).finish());
            const qReply = types.CardBookGetDailyQuotaReply.decode(qRes.body);
            dailyGiftRemaining = Math.max(0, toNum(qReply.daily_gift_remaining));
            dailyRequestRemaining = Math.max(0, toNum(qReply.daily_request_remaining));
        } catch {
            // 额度查询失败时回退配置上限
        }

        let inbox: any[] = [];
        if (includeInbox) {
            try {
                const iRes = await sendMsgAsync('gamepb.cardbookpb.CardBookService', 'GetCardInbox', types.CardBookGetCardInboxRequest.encode({}).finish());
                const iReply = types.CardBookGetCardInboxReply.decode(iRes.body);
                inbox = (iReply.messages || []).map((msg: any) => {
                    const cid = toNum(msg.card_id);
                    const cfg = CARD_MAP.get(cid);
                    return {
                        messageId: String(msg.message_id || ''),
                        type: toNum(msg.type), // 1=赠卡, 2=求卡
                        fromGid: String(toNum(msg.from_gid) || ''),
                        senderName: String(msg.sender_name || ''),
                        cardId: cid,
                        cardName: cfg?.name || `明信片 #${cid}`,
                        createdAt: toNum(msg.created_at) * 1000,
                    };
                }).filter((m: any) => m.messageId);
            } catch {
                inbox = [];
            }
        }

        return {
            unlocked: true,
            bookId: defaultBookId,
            bookName: travelBundle.cardBook.books[0]?.name || '四川图册',
            ownedCount: uniqueOwnedCount,
            totalCount: cards.length,
            fragment: itemDto(travelBundle.battlePass.fragmentItemId, fragmentCount),
            dailyGiftRemaining,
            dailyRequestRemaining,
            claimableRewardCount: progressRewards.filter((r: any) => r.canClaim).length,
            pendingGiftCount: inbox.filter((m: any) => m.type === 1).length,
            progressRewards,
            cards,
            inbox,
        };
    } catch (err: any) {
        logWarn('系统', `拉取明信片图册状态失败: ${err?.message || err}`);
        return {
            unlocked: false,
            bookId: defaultBookId,
            bookName: travelBundle.cardBook.books[0]?.name || '四川图册',
            ownedCount: 0,
            totalCount: travelBundle.cardBook.cards.length,
            fragment: itemDto(travelBundle.battlePass.fragmentItemId, fragmentCount),
            dailyGiftRemaining: 0,
            dailyRequestRemaining: 0,
            claimableRewardCount: 0,
            pendingGiftCount: 0,
            progressRewards: [],
            cards: [],
            inbox: [],
        };
    }
}

async function fetchDiariesDto(limit = 12): Promise<any[]> {
    try {
        const req = types.TravelGetDiariesRequest.encode({ before_trip_id: 0, limit }).finish();
        const res = await sendMsgAsync('gamepb.travelpb.TravelService', 'GetDiaries', req);
        const reply = types.TravelGetDiariesReply.decode(res.body);
        return (reply.diaries || []).map((d: any) => ({
            tripId: String(toNum(d.trip_id)),
            arrivedAt: toNum(d.arrived_at) * 1000,
            date: String(d.date || ''),
            weather: String(d.weather || ''),
            cityName: String(d.city_name || CITY_MAP.get(toNum(d.city_id))?.name || ''),
            hiddenCityName: String(d.hidden_city_name || ''),
            dogName: String(d.dog_name || ''),
            companionName: String(d.companion_name || ''),
            content: String(d.content || ''),
            rewards: (d.rewards || []).flatMap((r: any) => (r.items || []).map((ri: any) => rewardItemDto(ri.item))),
        }));
    } catch {
        return [];
    }
}

async function getTravelActivity(options: { includeDiaries?: boolean; includeInbox?: boolean } = {}) {
    const nowSec = getServerTimeSec();
    const bag = await readTravelBagCounts();
    const battlePass = await fetchBattlePassDto(nowSec);

    let travel: any = { unlocked: false };
    try {
        const infoRes = await sendMsgAsync('gamepb.travelpb.TravelService', 'GetTravelInfo', types.TravelGetTravelInfoRequest.encode({}).finish());
        const infoReply = types.TravelGetTravelInfoReply.decode(infoRes.body);
        let citiesRaw: any[] = [];
        try {
            const mapRes = await sendMsgAsync('gamepb.travelpb.TravelService', 'GetMap', types.TravelGetMapRequest.encode({}).finish());
            citiesRaw = types.TravelGetMapReply.decode(mapRes.body).cities || [];
        } catch {
            citiesRaw = [];
        }
        const ownedDogIds = await fetchOwnedTravelDogIds();
        travel = formatTravelSummaryDto(infoReply.summary, citiesRaw, bag.bagMap, nowSec, ownedDogIds);
    } catch (err: any) {
        logWarn('系统', `拉取宠物游历状态失败: ${err?.message || err}`);
        travel = {
            unlocked: false,
            profile: { level: 1, exp: 0, nextLevelExp: 200 },
            dogs: [],
            foods: [],
            toys: [],
            goods: [],
            cities: [],
            letters: [],
            initialItem: { pending: false, items: [] },
            pendingSettle: null,
            canClaimSettle: false,
            canStartTravel: false,
        };
    }

    const cardBook = await fetchCardBookDto(bag.fragment, options.includeInbox !== false);
    const diaries = options.includeDiaries === true && travel.unlocked ? await fetchDiariesDto(15) : null;

    return {
        serverTime: nowSec * 1000,
        title: battlePass?.title || '川蜀纪行',
        icon: '/activity-assets/travel/icon.png',
        items: {
            coin: itemDto(travelBundle.battlePass.coinItemId, bag.coin),
            fragment: itemDto(travelBundle.battlePass.fragmentItemId, bag.fragment),
            exp: itemDto(travelBundle.battlePass.scoreItemId, battlePass?.score ?? bag.exp),
        },
        battlePass,
        travel,
        cardBook,
        diaries,
    };
}

async function performTravelOperation(action: string, input: any = {}): Promise<any> {
    if (action === 'getDiaries') {
        return { diaries: await fetchDiariesDto(Math.min(30, Math.max(5, toNum(input?.limit) || 15))) };
    }

    if (action === 'claimPass') {
        const state = await getTravelActivity({ includeInbox: false });
        if (!state.battlePass?.active) fail('TRAVEL_PASS_ENDED', '川蜀纪行战令活动暂未开放或已结束');
        const tierId = Math.max(0, toNum(input?.tierId));
        if (tierId === 0 && !state.battlePass.canClaimAll) fail('TRAVEL_PASS_NOTHING_TO_CLAIM', '当前没有可领取的战令奖励');
        const req = types.GrowthFundOperateRequest.encode({
            id: state.battlePass.activityId,
            cmd: CMD_GROWTH_FUND_CLAIM,
            growth_fund_claim: { tier_id: tierId },
        }).finish();
        const res = await sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', req);
        const reply = types.GrowthFundOperateReply.decode(res.body);
        const rewards = (reply.growth_fund_claim?.awards || []).map(rewardItemDto);
        return { activity: await getTravelActivity(), rewards };
    }

    if (action === 'buyPassExp') {
        const state = await getTravelActivity({ includeInbox: false });
        if (!state.battlePass?.active) fail('TRAVEL_PASS_ENDED', '川蜀纪行战令活动暂未开放或已结束');
        const diamondCount = positiveInt(input?.diamondCount, 'INVALID_DIAMOND_COUNT', '钻石数量');
        const req = types.GrowthFundOperateRequest.encode({
            id: state.battlePass.activityId,
            cmd: CMD_GROWTH_FUND_BUY_EXP,
            growth_fund_buy_exp: { diamond_count: diamondCount },
        }).finish();
        const res = await sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', req);
        const reply = types.GrowthFundOperateReply.decode(res.body);
        return {
            activity: await getTravelActivity(),
            buyExpResult: {
                addedScore: toNum(reply.growth_fund_buy_exp?.added_score),
                score: toNum(reply.growth_fund_buy_exp?.score),
                level: toNum(reply.growth_fund_buy_exp?.level),
            },
        };
    }

    if (action === 'claimInitialItem') {
        const req = types.TravelClaimInitialItemRequest.encode({}).finish();
        const res = await sendMsgAsync('gamepb.travelpb.TravelService', 'ClaimInitialItem', req);
        types.TravelClaimInitialItemReply.decode(res.body);
        return { activity: await getTravelActivity(), message: '已领取宠物游历初始行囊礼包' };
    }

    if (action === 'claimSettle') {
        const req = types.TravelClaimSettleRequest.encode({}).finish();
        const res = await sendMsgAsync('gamepb.travelpb.TravelService', 'ClaimSettle', req);
        const reply = types.TravelClaimSettleReply.decode(res.body);
        const claimed = formatSettleView(reply.claimed);
        return {
            activity: await getTravelActivity({ includeDiaries: true }),
            rewards: claimed?.rewards || [],
            settled: claimed,
        };
    }

    if (action === 'claimLetter') {
        const uid = toNum(input?.uid);
        const allRewards: any[] = [];
        if (uid > 0) {
            const req = types.TravelClaimLetterRequest.encode({ uid }).finish();
            const res = await sendMsgAsync('gamepb.travelpb.TravelService', 'ClaimLetter', req);
            const reply = types.TravelClaimLetterReply.decode(res.body);
            allRewards.push(...(reply.items || []).map(rewardItemDto));
        } else {
            const state = await getTravelActivity({ includeInbox: false });
            const letters = state.travel?.letters || [];
            if (!letters.length) fail('TRAVEL_NO_LETTERS', '当前没有待领取的旅行信件');
            for (const letter of letters) {
                const req = types.TravelClaimLetterRequest.encode({ uid: toNum(letter.uid) }).finish();
                const res = await sendMsgAsync('gamepb.travelpb.TravelService', 'ClaimLetter', req);
                const reply = types.TravelClaimLetterReply.decode(res.body);
                allRewards.push(...(reply.items || []).map(rewardItemDto));
            }
        }
        return { activity: await getTravelActivity(), rewards: allRewards };
    }

    if (action === 'placeItem') {
        const foodId = positiveInt(input?.foodId, 'INVALID_FOOD_ID', '旅行食物');
        const foodCount = positiveInt(input?.foodCount ?? 1, 'INVALID_FOOD_COUNT', '食物数量');
        const dogId = Math.max(0, toNum(input?.dogId));
        const toyId = Math.max(0, toNum(input?.toyId));
        const toyCount = toyId > 0 ? positiveInt(input?.toyCount ?? 1, 'INVALID_TOY_COUNT', '玩具数量') : 0;
        const payload: any = {
            dog_id: dogId,
            foods: [{ id: foodId, count: foodCount }],
            toys: toyId > 0 ? [{ id: toyId, count: toyCount }] : [],
            host_gid: 0,
            trip_id: 0,
            invite_token: '',
        };
        const req = types.TravelPlaceItemRequest.encode(payload).finish();
        const res = await sendMsgAsync('gamepb.travelpb.TravelService', 'PlaceItem', req);
        types.TravelPlaceItemReply.decode(res.body);
        return { activity: await getTravelActivity(), message: '已配置行囊并准备出游' };
    }

    if (action === 'buyGoods') {
        const goodsId = positiveInt(input?.goodsId, 'INVALID_GOODS_ID', '游历商品 ID');
        const num = positiveInt(input?.num ?? 1, 'INVALID_BUY_NUM', '购买数量');
        const req = types.TravelBuyGoodsRequest.encode({ goods_id: goodsId, num }).finish();
        const res = await sendMsgAsync('gamepb.travelpb.TravelService', 'BuyGoods', req);
        const reply = types.TravelBuyGoodsReply.decode(res.body);
        const rewards = (reply.get_items || []).map(rewardItemDto);
        return { activity: await getTravelActivity(), rewards };
    }

    if (action === 'claimBookReward') {
        const rewardId = Math.max(0, toNum(input?.rewardId));
        const bookId = Math.max(1, toNum(input?.bookId) || 1);
        const allRewards: any[] = [];
        if (rewardId > 0) {
            const req = types.CardBookClaimBookProgressRewardRequest.encode({ reward_id: rewardId, book_id: bookId }).finish();
            const res = await sendMsgAsync('gamepb.cardbookpb.CardBookService', 'ClaimBookProgressReward', req);
            const reply = types.CardBookClaimBookProgressRewardReply.decode(res.body);
            allRewards.push(...(reply.rewards || []).map(rewardItemDto));
        } else {
            const state = await getTravelActivity({ includeInbox: false });
            const claimables = (state.cardBook?.progressRewards || []).filter((r: any) => r.canClaim);
            if (!claimables.length) fail('CARDBOOK_NO_REWARD', '当前没有可领取的图册进度奖励');
            for (const row of claimables) {
                const req = types.CardBookClaimBookProgressRewardRequest.encode({ reward_id: row.id, book_id: row.bookId }).finish();
                const res = await sendMsgAsync('gamepb.cardbookpb.CardBookService', 'ClaimBookProgressReward', req);
                const reply = types.CardBookClaimBookProgressRewardReply.decode(res.body);
                allRewards.push(...(reply.rewards || []).map(rewardItemDto));
            }
        }
        return { activity: await getTravelActivity(), rewards: allRewards };
    }

    if (action === 'unlockCard') {
        const cardId = positiveInt(input?.cardId, 'INVALID_CARD_ID', '明信片 ID');
        const req = types.CardBookUnlockCardByFragmentRequest.encode({ card_id: cardId }).finish();
        const res = await sendMsgAsync('gamepb.cardbookpb.CardBookService', 'UnlockCardByFragment', req);
        types.CardBookUnlockCardByFragmentReply.decode(res.body);
        const cfg = CARD_MAP.get(cardId);
        return { activity: await getTravelActivity(), message: `已使用碎片解锁明信片「${cfg?.name || cardId}」` };
    }

    if (action === 'claimCardGift') {
        const messageId = String(input?.messageId || '').trim();
        const allRewards: any[] = [];
        if (messageId && messageId !== 'all') {
            const req = types.CardBookClaimCardGiftRequest.encode({ message_id: messageId }).finish();
            const res = await sendMsgAsync('gamepb.cardbookpb.CardBookService', 'ClaimCardGift', req);
            const reply = types.CardBookClaimCardGiftReply.decode(res.body);
            allRewards.push(...(reply.rewards || []).map(rewardItemDto));
        } else {
            const state = await getTravelActivity({ includeInbox: true });
            const gifts = (state.cardBook?.inbox || []).filter((m: any) => m.type === 1);
            if (!gifts.length) fail('CARDBOOK_NO_GIFT', '收件箱中没有待领取的好友赠卡');
            for (const gift of gifts) {
                const req = types.CardBookClaimCardGiftRequest.encode({ message_id: gift.messageId }).finish();
                const res = await sendMsgAsync('gamepb.cardbookpb.CardBookService', 'ClaimCardGift', req);
                const reply = types.CardBookClaimCardGiftReply.decode(res.body);
                allRewards.push(...(reply.rewards || []).map(rewardItemDto));
            }
        }
        return { activity: await getTravelActivity(), rewards: allRewards, message: '已领取好友赠送的明信片' };
    }

    if (action === 'agreeCardRequest' || action === 'rejectCardRequest') {
        const messageId = String(input?.messageId || '').trim();
        if (!messageId) fail('INVALID_MESSAGE_ID', '缺少有效的收件箱消息 ID');
        if (action === 'agreeCardRequest') {
            const req = types.CardBookAgreeCardRequestRequest.encode({ message_id: messageId }).finish();
            const res = await sendMsgAsync('gamepb.cardbookpb.CardBookService', 'AgreeCardRequest', req);
            types.CardBookAgreeCardRequestReply.decode(res.body);
            return { activity: await getTravelActivity(), message: '已同意并向好友赠送该明信片' };
        }
        const req = types.CardBookRejectCardRequestRequest.encode({ message_id: messageId }).finish();
        const res = await sendMsgAsync('gamepb.cardbookpb.CardBookService', 'RejectCardRequest', req);
        types.CardBookRejectCardRequestReply.decode(res.body);
        return { activity: await getTravelActivity(), message: '已拒绝该求卡请求' };
    }

    fail('INVALID_TRAVEL_ACTION', `不支持的川蜀纪行操作: ${action}`);
}

function operateTravelActivity(action: string, input: any = {}): Promise<any> {
    const pending = mutationTail.then(() => performTravelOperation(action, input));
    mutationTail = pending.catch(() => {});
    return pending;
}

interface TravelAutomationOptions {
    autoRewards?: boolean;
    autoDispatch?: boolean;
    autoBuyFood?: boolean;
    autoUnlockCard?: boolean;
}

interface TravelAutomationResult {
    nextWakeAtMs: number;
}

function formatRemainShort(targetMs: number, nowMs: number): string {
    const diffSec = Math.max(1, Math.ceil((targetMs - nowMs) / 1000));
    if (diffSec < 60) return `${diffSec} 秒`;
    const mins = Math.floor(diffSec / 60);
    const secs = diffSec % 60;
    if (mins < 60) return secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`;
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    return remMins > 0 ? `${hours} 小时 ${remMins} 分` : `${hours} 小时`;
}

function logDispatchSkipOnce(key: string, message: string): void {
    if (lastDispatchSkipKey === key) return;
    lastDispatchSkipKey = key;
    log('活动', message, {
        module: 'task',
        event: 'travel_daily',
        result: 'skipped',
    });
}

function computeTravelNextWakeAtMs(travelState: any, nowMs: number): number {
    if (!travelState?.unlocked) return 0;
    const candidates: number[] = [];
    const dogs = travelState.dogs || [];
    const activeDog = dogs.find((d: any) => d.phase === 1 || d.phase === 2);
    if (activeDog) {
        const endAt = activeDog.phase === 2 ? Number(travelState.travelEndAt || 0) : Number(travelState.prepareEndAt || 0);
        if (endAt > nowMs) candidates.push(endAt + 5000);
    } else if (dogs.length > 0 && !dogs.some((d: any) => d.phase === 0 && !d.fatigued)) {
        const fatigueEnds = dogs
            .map((d: any) => Number(d.fatigueUntil || 0))
            .filter((ts: number) => ts > nowMs);
        if (fatigueEnds.length > 0) {
            candidates.push(Math.min(...fatigueEnds) + 5000);
        }
    }
    return candidates.length > 0 ? Math.min(...candidates) : 0;
}

async function runTravelAutomation(options: TravelAutomationOptions = {}): Promise<TravelAutomationResult> {
    const autoRewards = options.autoRewards !== false;
    const autoDispatch = options.autoDispatch === true;
    const autoBuyFood = options.autoBuyFood === true;
    const autoUnlockCard = options.autoUnlockCard === true;
    if (!autoRewards && !autoDispatch && !autoBuyFood && !autoUnlockCard) {
        return { nextWakeAtMs: 0 };
    }

    try {
        let state = await getTravelActivity({ includeInbox: autoRewards });

        // 1. 游历循环前置：只要开启自动领奖或自动派遣，就先领初始行囊并结算已完成的游历，避免卡在待结算
        if ((autoRewards || autoDispatch) && state.travel?.unlocked) {
            if (state.travel.initialItem?.pending) {
                const res = await operateTravelActivity('claimInitialItem');
                if (res?.activity) state = res.activity;
                log('活动', '宠物游历：自动领取初始行囊礼包', {
                    module: 'task',
                    event: 'travel_daily',
                    result: 'ok',
                });
            }
            if (state.travel.canClaimSettle) {
                const res = await operateTravelActivity('claimSettle');
                if (res?.activity) state = res.activity;
                const summary = (res.rewards || []).map((r: any) => `${r.name}×${r.count}`).slice(0, 4).join('、') || '游历收益';
                recordOperation('taskClaim', 1);
                lastDispatchSkipKey = '';
                log('活动', `宠物游历：自动结算游历收获（${summary}）`, {
                    module: 'task',
                    event: 'travel_daily',
                    result: 'ok',
                });
            }
        }

        // 2. 基础福利自动领取：川蜀战令、游历信件、明信片进度奖/收件箱赠卡
        if (autoRewards) {
            if (state.battlePass?.canClaimAll) {
                const res = await operateTravelActivity('claimPass', { tierId: 0 });
                if (res?.activity) state = res.activity;
                const summary = (res.rewards || []).map((r: any) => `${r.name}×${r.count}`).slice(0, 4).join('、') || '战令奖励';
                recordOperation('taskClaim', 1);
                log('活动', `川蜀纪行：自动领取战令奖励（${summary}）`, {
                    module: 'task',
                    event: 'travel_daily',
                    result: 'ok',
                });
            }

            if (state.travel?.unlocked && (state.travel.letters || []).length > 0) {
                const count = state.travel.letters.length;
                const res = await operateTravelActivity('claimLetter', { uid: 0 });
                if (res?.activity) state = res.activity;
                recordOperation('taskClaim', 1);
                log('活动', `宠物游历：自动领取 ${count} 封旅行信件奖励`, {
                    module: 'task',
                    event: 'travel_daily',
                    result: 'ok',
                });
            }

            if (state.cardBook?.unlocked) {
                if (state.cardBook.claimableRewardCount > 0) {
                    const res = await operateTravelActivity('claimBookReward', { rewardId: 0, bookId: state.cardBook.bookId });
                    if (res?.activity) state = res.activity;
                    const summary = (res.rewards || []).map((r: any) => `${r.name}×${r.count}`).join('、') || '进度奖励';
                    recordOperation('taskClaim', 1);
                    log('活动', `明信片图册：自动领取收集进度奖励（${summary}）`, {
                        module: 'task',
                        event: 'travel_daily',
                        result: 'ok',
                    });
                }
                if (state.cardBook.pendingGiftCount > 0) {
                    const giftCount = state.cardBook.pendingGiftCount;
                    const res = await operateTravelActivity('claimCardGift', { messageId: 'all' });
                    if (res?.activity) state = res.activity;
                    log('活动', `明信片图册：自动领取收件箱中 ${giftCount} 张好友赠卡`, {
                        module: 'task',
                        event: 'travel_daily',
                        result: 'ok',
                    });
                }
            }
        }

        // 3. 明信片图册：按碎片消耗从低到高自动解锁未拥有卡牌
        if (autoUnlockCard && state.cardBook?.unlocked) {
            let unlockedCount = 0;
            // 单轮最多连续解锁 10 张，避免长串 RPC 占用网关过久
            while (unlockedCount < 10) {
                const candidate = (state.cardBook.cards || [])
                    .filter((c: any) => !c.owned && c.canUnlockByFragment && c.unlockFragmentCost > 0)
                    .sort((a: any, b: any) => a.unlockFragmentCost - b.unlockFragmentCost || a.id - b.id)[0];
                if (!candidate) break;
                const res = await operateTravelActivity('unlockCard', { cardId: candidate.id });
                if (res?.activity) state = res.activity;
                unlockedCount += 1;
                log('活动', `明信片图册：自动消耗 ${candidate.unlockFragmentCost} 碎片解锁「${candidate.name}」`, {
                    module: 'task',
                    event: 'travel_daily',
                    result: 'ok',
                });
            }
            if (unlockedCount > 0 && autoRewards && state.cardBook?.claimableRewardCount > 0) {
                const res = await operateTravelActivity('claimBookReward', { rewardId: 0, bookId: state.cardBook.bookId });
                if (res?.activity) state = res.activity;
                const summary = (res.rewards || []).map((r: any) => `${r.name}×${r.count}`).join('、') || '进度奖励';
                recordOperation('taskClaim', 1);
                log('活动', `明信片图册：解锁后自动领取进度奖励（${summary}）`, {
                    module: 'task',
                    event: 'travel_daily',
                    result: 'ok',
                });
            }
        }

        // 4. 宠物游历：自动补货食物 + 自动装包派宠出发
        if (autoDispatch && state.travel?.unlocked) {
            const nowMs = state.serverTime || Date.now();
            if (!state.travel.canStartTravel) {
                const activeDog = (state.travel.dogs || []).find((d: any) => d.phase === 1 || d.phase === 2);
                if (activeDog) {
                    const endAt = activeDog.phase === 2 ? Number(state.travel.travelEndAt || 0) : Number(state.travel.prepareEndAt || 0);
                    const remainText = endAt > nowMs ? `，约 ${formatRemainShort(endAt, nowMs)} 后完成` : '';
                    logDispatchSkipOnce(
                        `active:${activeDog.dogId}:${activeDog.phase}:${endAt}`,
                        `宠物游历：「${activeDog.name}」当前${activeDog.phaseText}${remainText}，等待完成后自动结算并继续出发`,
                    );
                } else {
                    const fatiguedDogs = (state.travel.dogs || []).filter((d: any) => d.fatigued);
                    if (fatiguedDogs.length > 0) {
                        const earliest = Math.min(...fatiguedDogs.map((d: any) => Number(d.fatigueUntil || 0)).filter((ts: number) => ts > nowMs));
                        const remainText = earliest > nowMs ? `，最早约 ${formatRemainShort(earliest, nowMs)} 后恢复` : '';
                        logDispatchSkipOnce(
                            `fatigued:${earliest || 0}`,
                            `宠物游历：当前可用宠物均处于疲劳中${remainText}，暂缓自动派遣`,
                        );
                    }
                }
            } else {
                const idleDog = (state.travel.dogs || []).find((d: any) => d.phase === 0 && !d.fatigued);
                if (idleDog) {
                    const pickFood = (travelState: any) => {
                        const level = travelState.profile?.level || 1;
                        const inStock = (travelState.foods || []).filter((f: any) => f.count > 0);
                        const levelMatched = inStock.filter((f: any) => (f.requiredLevel || 1) <= level);
                        const pool = levelMatched.length > 0 ? levelMatched : inStock;
                        return pool.sort((a: any, b: any) => (b.requiredLevel || 1) - (a.requiredLevel || 1) || a.id - b.id)[0] || null;
                    };

                    let chosenFood = pickFood(state.travel);
                    if (!chosenFood && autoBuyFood) {
                        const buyCandidate = (state.travel.goods || [])
                            .filter((g: any) => g.unlocked && !g.soldOut && FOOD_ID_SET.has(g.item?.id))
                            .sort((a: any, b: any) => a.price - b.price || a.goodsId - b.goodsId)[0];
                        if (buyCandidate) {
                            try {
                                const buyRes = await operateTravelActivity('buyGoods', { goodsId: buyCandidate.goodsId, num: 1 });
                                if (buyRes?.activity) state = buyRes.activity;
                                log('活动', `宠物游历：库存食物为空，自动补购「${buyCandidate.item.name}」×1`, {
                                    module: 'task',
                                    event: 'travel_daily',
                                    result: 'ok',
                                });
                                chosenFood = pickFood(state.travel);
                            } catch (buyErr: any) {
                                logWarn('活动', `宠物游历自动补购食物跳过: ${buyErr?.message || buyErr}`);
                            }
                        } else {
                            logDispatchSkipOnce('no_buyable_food', '宠物游历：库存食物为空，且游历商店暂无可补购食物，跳过自动派遣');
                        }
                    } else if (!chosenFood) {
                        logDispatchSkipOnce('no_food_auto_buy_off', '宠物游历：行囊暂无可用游历食物，且未开启「游历自动补购食物」，跳过自动派遣');
                    }

                    if (chosenFood) {
                        const chosenToy = (state.travel.toys || []).find((t: any) => t.count > 0) || null;
                        const res = await operateTravelActivity('placeItem', {
                            dogId: idleDog.dogId,
                            foodId: chosenFood.id,
                            foodCount: 1,
                            toyId: chosenToy ? chosenToy.id : 0,
                            toyCount: chosenToy ? 1 : 0,
                        });
                        if (res?.activity) state = res.activity;
                        lastDispatchSkipKey = '';
                        const toyDesc = chosenToy ? ` + 「${chosenToy.name}」` : '';
                        log('活动', `宠物游历：自动派遣「${idleDog.name}」携带「${chosenFood.name}」${toyDesc}出发游历`, {
                            module: 'task',
                            event: 'travel_daily',
                            result: 'ok',
                        });
                    }
                }
            }
        }

        const nextWakeAtMs = (autoDispatch || autoRewards)
            ? computeTravelNextWakeAtMs(state.travel, state.serverTime || Date.now())
            : 0;
        return { nextWakeAtMs };
    } catch (error: any) {
        logWarn('活动', `川蜀纪行自动化巡检失败: ${error?.message || error}`);
        return { nextWakeAtMs: 0 };
    }
}

async function performDailyTravelAutomation(_force = false): Promise<void> {
    await runTravelAutomation({ autoRewards: true });
}

module.exports = {
    getTravelActivity,
    operateTravelActivity,
    runTravelAutomation,
    performDailyTravelAutomation,
};
