import config from '../activity-data/maple-market-20261117.json';

export {};

const { sendMsgAsync, getUserState } = require('../utils/network');
const { types } = require('../utils/proto');
const { getServerTimeSec, getSystemDateKey, log, logWarn, toNum } = require('../utils/utils');
const { getItemById, getItemImageById } = require('../config/gameConfig');
const warehouse = require('./warehouse');
const { recordOperation } = require('./stats');

const GROUP_ID = config.groupId;
const DEFAULT_ACTIVITY_ID = config.activityId;
const CLIENT_ID_MAPLE_MARKET = 191;
const BR_TAG_RE = /<br\s*\/?>/gi;
const HTML_TAG_RE = /<[^>]+>/g;
const LINE_SPLIT_RE = /\r?\n/;
const POSITIVE_INT_RE = /^[1-9]\d*$/;

const OPERATIONS = {
    claimSeed: { cmd: 91, field: 'maple_market_claim_seed' },
    getShop: { cmd: 92, field: 'maple_market_get_shop' },
    sell: { cmd: 93, field: 'maple_market_sell' },
    getBoostLog: { cmd: 94, field: 'maple_market_get_boost_log' },
    getPurchaseLog: { cmd: 95, field: 'maple_market_get_purchase_log' },
    exchange: { cmd: 96, field: 'maple_market_exchange' },
    getGoodsList: { cmd: 97, field: 'maple_market_get_goods_list' },
    share: { cmd: 98, field: 'maple_market_share' },
    claimCommission: { cmd: 99, field: 'maple_market_claim_commission' },
} as const;

type MapleOperationKey = keyof typeof OPERATIONS;

// 单个账号 Worker 内的写操作串行队列，避免重复提交或并发扣减库存
let mutationTail: Promise<any> = Promise.resolve();
let unavailableDateKey = '';

function fail(code: string, message: string): never {
    throw Object.assign(new Error(message), { code });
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
        // 非 JSON 描述时按普通多行文本回退解析
    }
    return raw
        .replace(BR_TAG_RE, '\n')
        .replace(HTML_TAG_RE, '')
        .split(LINE_SPLIT_RE)
        .map(line => line.trim())
        .filter(Boolean);
}

function resolvePriceTier(price: number): { index: number; name: string } {
    const tiers = [...config.finalPriceTiers].sort((a, b) => a.min - b.min);
    if (!tiers.length || price <= 0) return { index: 0, name: '普通' };
    const matched = tiers.find(tier => price >= tier.min && price <= tier.max);
    const chosen = matched || [...tiers].reverse().find(tier => price >= tier.min) || tiers[0];
    const index = chosen.name === '超高价' ? 2 : chosen.name === '高价' ? 1 : 0;
    return { index, name: chosen.name };
}

function findMapleEntry(reply: any): { groupHead: any; entry: any } | null {
    for (const group of reply?.groups || []) {
        const groupId = String(group?.head?.id || '');
        if (
            groupId === DEFAULT_ACTIVITY_ID
            || toNum(group?.head?.client_id) === CLIENT_ID_MAPLE_MARKET
            || group?.maple_market
        ) {
            return { groupHead: group.head, entry: group };
        }
        for (const child of group?.children || []) {
            const childId = String(child?.head?.id || '');
            if (
                childId === DEFAULT_ACTIVITY_ID
                || toNum(child?.head?.client_id) === CLIENT_ID_MAPLE_MARKET
                || child?.maple_market
            ) {
                return { groupHead: group.head, entry: child };
            }
        }
    }
    return null;
}

async function fetchRawMapleEntry(): Promise<{ groupHead: any; entry: any }> {
    const body = types.ActivityListRequest.encode({ game_scene_id: 1 }).finish();
    const response = await sendMsgAsync('gamepb.activitypb.ActivityService', 'List', body);
    const decoded = types.MapleMarketListReply.decode(response.body);
    const found = findMapleEntry(decoded);
    if (!found?.entry?.head) {
        fail('MAPLE_MARKET_UNAVAILABLE', '以薯换福活动暂未开放或数据不可用');
    }
    return found;
}

async function sendMapleOperate(activityId: string, key: MapleOperationKey, params: any = {}): Promise<any> {
    const op = OPERATIONS[key];
    const reqBody = types.MapleMarketOperateRequest.encode({
        id: activityId,
        cmd: op.cmd,
        [op.field]: params,
    }).finish();
    const response = await sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', reqBody);
    const reply = types.MapleMarketOperateReply.decode(response.body);
    if (String(reply.id) !== String(activityId) || toNum(reply.cmd) !== op.cmd || !reply[op.field]) {
        fail('MAPLE_MARKET_RESULT_UNKNOWN', '以薯换福操作回包未能确认，请刷新后核对');
    }
    return reply;
}

async function readBagCounts(): Promise<{ cropAvailable: number; cropLocked: number; seedCount: number; bagCoinCount: number }> {
    try {
        const bagReply = await warehouse.getBag();
        const items = warehouse.getBagItems(bagReply);
        let cropAvailable = 0;
        let cropLocked = 0;
        let seedCount = 0;
        let bagCoinCount = 0;
        for (const item of items) {
            const id = toNum(item?.id);
            const count = Math.max(0, toNum(item?.count));
            if (id === config.cropItemId) {
                if (warehouse.isItemLocked(item)) cropLocked += count;
                else cropAvailable += count;
            } else if (id === config.seedItemId) {
                seedCount += count;
            } else if (id === config.activityCoinItemId) {
                bagCoinCount += count;
            }
        }
        return { cropAvailable, cropLocked, seedCount, bagCoinCount };
    } catch {
        return { cropAvailable: 0, cropLocked: 0, seedCount: 0, bagCoinCount: 0 };
    }
}

function formatShopDto(shopRsp: any, targetGid: number, selfGid: number): any {
    const shop = shopRsp?.shop;
    if (!shop) return null;
    const basePrice = Math.max(0, toNum(shop.base_price));
    const boostValue = Math.max(0, toNum(shop.boost_value));
    const finalPrice = basePrice + boostValue;
    const tier = resolvePriceTier(finalPrice);
    const ownerGid = toNum(shop.owner?.gid) || targetGid;
    return {
        targetGid: String(ownerGid || targetGid || selfGid || ''),
        isSelf: selfGid > 0 && ownerGid > 0 ? ownerGid === selfGid : targetGid === selfGid,
        basePrice,
        boostValue,
        finalPrice,
        tierIndex: tier.index,
        tierName: tier.name,
        remainQuota: Math.max(0, toNum(shop.remain_quota)),
        canSell: shopRsp?.can_sell === true,
        owner: shop.owner ? {
            gid: String(toNum(shop.owner.gid) || ''),
            name: String(shop.owner.name || ''),
            avatar: String(shop.owner.avatar || ''),
            level: Math.max(0, toNum(shop.owner.level)),
        } : null,
    };
}

function mergeGoodsDto(dynamicGoods: any[], coinBalance: number, activityDay: number): any[] {
    const dynamicMap = new Map<number, any>();
    for (const entry of dynamicGoods || []) {
        dynamicMap.set(toNum(entry?.goods_id), entry);
    }
    return config.goods.map(staticGood => {
        const live = dynamicMap.get(staticGood.id);
        const price = live ? Math.max(0, toNum(live.activity_coin_price)) : staticGood.price;
        const limitType = live ? toNum(live.limit_type) : staticGood.restrictionType;
        const limitTimes = live ? Math.max(0, toNum(live.limit_times)) : staticGood.restrictionTimes;
        const purchasedDaily = Math.max(0, toNum(live?.purchased_daily));
        const purchasedTotal = Math.max(0, toNum(live?.purchased_total));
        const used = limitType === 1 ? purchasedDaily : limitType === 2 ? purchasedTotal : 0;
        const remaining = limitType === 1 || limitType === 2 ? Math.max(0, limitTimes - used) : null;
        const unlocked = staticGood.openDay <= 0 || activityDay >= staticGood.openDay;
        const soldOut = remaining !== null && remaining <= 0;
        const affordable = price <= 0 || coinBalance >= price;
        const exchangeable = live
            ? live.exchangeable === true && unlocked && !soldOut && affordable
            : unlocked && !soldOut && affordable;
        const rewards = staticGood.items.map(entry => itemDto(entry.id, entry.count));
        const primaryItem = rewards[0] || itemDto(0, 1);
        return {
            id: staticGood.id,
            name: staticGood.name || primaryItem.name,
            item: primaryItem,
            rewards,
            price,
            limitType,
            limitTimes,
            usedCount: used,
            purchasedDaily,
            purchasedTotal,
            remaining,
            openDay: staticGood.openDay,
            unlocked,
            soldOut,
            affordable,
            exchangeable,
        };
    }).sort((left, right) => Number(left.soldOut) - Number(right.soldOut) || left.id - right.id);
}

interface GetMapleOptions {
    viewShopGid?: unknown;
    includeShop?: boolean;
    includeGoods?: boolean;
    includeLogs?: boolean;
}

async function getMapleMarketActivity(options: GetMapleOptions = {}) {
    const { groupHead, entry } = await fetchRawMapleEntry();
    const head = entry.head;
    const activityId = String(head.id || DEFAULT_ACTIVITY_ID);
    const body = entry.maple_market || {};
    const nowSec = getServerTimeSec();
    const startTimeSec = toNum(head.start_time || groupHead?.start_time);
    const endTimeSec = toNum(head.end_time || groupHead?.end_time);
    const settleStartSec = toNum(head.settle_start_time || groupHead?.settle_start_time);
    const status = toNum(head.status);
    const isSettling = status === 3 || (settleStartSec > 0 && nowSec >= settleStartSec && (endTimeSec <= 0 || nowSec < endTimeSec));
    const active = (status === 1 || status === 3)
        && (startTimeSec <= 0 || nowSec >= startTimeSec)
        && (endTimeSec <= 0 || nowSec < endTimeSec);
    const canTrade = active && !isSettling && status === 1;
    const activityDay = startTimeSec > 0 ? Math.max(1, Math.floor((nowSec - startTimeSec) / 86400) + 1) : 1;

    const selfGid = toNum(getUserState()?.gid);
    const requestedShopGid = options.viewShopGid !== undefined && options.viewShopGid !== null && String(options.viewShopGid).trim() !== ''
        ? toNum(options.viewShopGid)
        : selfGid;

    const bagCounts = await readBagCounts();
    let coinBalance = Math.max(toNum(body.activity_coin), bagCounts.bagCoinCount);

    let shop: any = null;
    if (options.includeShop !== false && canTrade && requestedShopGid > 0) {
        try {
            const shopReply = await sendMapleOperate(activityId, 'getShop', { target_gid: requestedShopGid });
            shop = formatShopDto(shopReply.maple_market_get_shop, requestedShopGid, selfGid);
        } catch {
            // 铺子单点查询失败时保留主活动快照返回
        }
    }

    if (!shop && (!requestedShopGid || requestedShopGid === selfGid)) {
        const fallbackBase = Math.max(0, toNum(body.base_price));
        const fallbackBoost = Math.max(0, toNum(body.boost_value || body.shop_state?.boost_value));
        if (fallbackBase > 0 || fallbackBoost > 0) {
            const finalPrice = fallbackBase + fallbackBoost;
            const tier = resolvePriceTier(finalPrice);
            shop = {
                targetGid: String(selfGid || ''),
                isSelf: true,
                basePrice: fallbackBase,
                boostValue: fallbackBoost,
                finalPrice,
                tierIndex: tier.index,
                tierName: tier.name,
                remainQuota: 0,
                canSell: canTrade,
                owner: null,
            };
        }
    }

    let dynamicGoods: any[] = [];
    if (options.includeGoods !== false && active) {
        try {
            const goodsReply = await sendMapleOperate(activityId, 'getGoodsList');
            const rsp = goodsReply.maple_market_get_goods_list;
            dynamicGoods = Array.isArray(rsp?.goods) ? rsp.goods : [];
            if (rsp?.activity_coin != null) {
                coinBalance = Math.max(coinBalance, toNum(rsp.activity_coin));
            }
        } catch {
            // 兑换列表失败时回退静态配置
        }
    }

    let purchaseLogs: any[] | null = null;
    if (options.includeLogs === true && active) {
        try {
            const logReply = await sendMapleOperate(activityId, 'getPurchaseLog');
            const logs = logReply.maple_market_get_purchase_log?.logs || [];
            purchaseLogs = logs.map((entryLog: any) => ({
                sellTime: toNum(entryLog.sell_time) * 1000,
                sellerGid: String(toNum(entryLog.seller_gid) || ''),
                sellerName: String(entryLog.seller_name || ''),
                sellerAvatar: String(entryLog.seller_avatar || ''),
                sellerLevel: Math.max(0, toNum(entryLog.seller_level)),
                soldCount: Math.max(0, toNum(entryLog.sold_count)),
                coinIncome: Math.max(0, toNum(entryLog.activity_coin_income)),
                goldIncome: Math.max(0, toNum(entryLog.income_gold)),
                commissionCoin: Math.max(0, toNum(entryLog.owner_commission_activity_coin)),
                commissionGold: Math.max(0, toNum(entryLog.owner_commission_gold)),
            }));
        } catch {
            purchaseLogs = [];
        }
    }

    const seedClaimed = body.daily_state?.seed_claimed === true;
    const shared = body.daily_state?.shared === true;
    const pendingCommissionCoin = Math.max(0, toNum(body.pending_commission_activity_coin));
    const pendingCommissionGold = Math.max(0, toNum(body.pending_commission_gold));
    const pendingCommissionCount = Math.max(0, toNum(body.pending_commission_count));
    const rules = parseRules(head.desc || groupHead?.desc);

    return {
        groupId: String(head.group_id || GROUP_ID),
        activityId,
        title: String(head.name || groupHead?.name || '以薯换福'),
        serverTime: nowSec * 1000,
        startTime: startTimeSec * 1000,
        endTime: endTimeSec * 1000,
        settleStartTime: settleStartSec * 1000,
        status,
        active,
        isSettling,
        canTrade,
        activityDay,
        selfGid: String(selfGid || ''),
        rules,
        items: {
            crop: itemDto(config.cropItemId, bagCounts.cropAvailable),
            cropLockedCount: bagCounts.cropLocked,
            seed: itemDto(config.seedItemId, bagCounts.seedCount),
            coin: itemDto(config.activityCoinItemId, coinBalance),
        },
        config: {
            baseSeedCount: config.baseSeedCount,
            shareRewardCount: config.shareRewardCount,
            coinRateBp: config.activityCoinRateBp,
            commissionCoinRateBp: config.ownerCommissionActivityCoinRateBp,
            basePriceTiers: config.basePriceTiers,
            finalPriceTiers: config.finalPriceTiers,
        },
        daily: {
            seedClaimed,
            canClaimSeed: canTrade && !seedClaimed,
            shared,
            canShare: canTrade && !shared,
        },
        commission: {
            pendingCount: pendingCommissionCount,
            pendingCoin: pendingCommissionCoin,
            pendingGold: pendingCommissionGold,
            canClaim: active && pendingCommissionCount > 0,
        },
        settlement: {
            settledCount: Math.max(0, toNum(body.settled_count)),
            settledCoin: Math.max(0, toNum(body.settled_activity_coin)),
            settledGold: Math.max(0, toNum(body.settled_gold)),
        },
        redDots: {
            seedUnclaimed: body.red_dots?.seed_unclaimed === true,
            shareUnclaimed: body.red_dots?.share_unclaimed === true,
            exchangeable: body.red_dots?.exchangeable === true,
            commissionClaimable: body.red_dots?.commission_claimable === true,
        },
        shop,
        goods: mergeGoodsDto(dynamicGoods, coinBalance, activityDay),
        purchaseLogs,
    };
}

function positiveInt(value: unknown, code: string, label: string): number {
    const text = String(value ?? '').trim();
    if (!POSITIVE_INT_RE.test(text)) fail(code, `${label}必须是正整数`);
    const parsed = Number(text);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) fail(code, `${label}超出有效范围`);
    return parsed;
}

async function performMapleOperation(action: string, input: any = {}) {
    if (action === 'getPurchaseLogs') {
        const snapshot = await getMapleMarketActivity({ includeShop: false, includeGoods: false, includeLogs: true });
        return { logs: snapshot.purchaseLogs || [], commission: snapshot.commission };
    }
    if (action === 'inspectShop') {
        const gid = positiveInt(input?.targetGid, 'INVALID_TARGET_GID', '好友 GID');
        const snapshot = await getMapleMarketActivity({ viewShopGid: gid, includeShop: true, includeGoods: false });
        return { activity: snapshot, shop: snapshot.shop };
    }
    if (action === 'scanFriendShops') {
        return await scanFriendShopsInternal(input);
    }

    const state = await getMapleMarketActivity({
        viewShopGid: action === 'sell' ? input?.targetGid : undefined,
        includeShop: action === 'sell' || action === 'share',
        includeGoods: action === 'exchange',
    });
    if (!state.active) fail('MAPLE_MARKET_ENDED', '以薯换福尚未开始或已经结束');

    if (action === 'claimSeed') {
        if (!state.canTrade) fail('MAPLE_MARKET_SETTLING', '当前已进入结算期，无法继续领取种子');
        if (state.daily.seedClaimed) fail('MAPLE_SEED_ALREADY_CLAIMED', '今日红薯种子已领取');
        const reply = await sendMapleOperate(state.activityId, 'claimSeed');
        const seed = reply.maple_market_claim_seed?.seed;
        const rewards = seed && toNum(seed.count) > 0 ? [rewardItemDto(seed)] : [];
        return { activity: await getMapleMarketActivity(), rewards };
    }

    if (action === 'share') {
        if (!state.canTrade) fail('MAPLE_MARKET_SETTLING', '当前已进入结算期，无法分享抬价');
        if (state.daily.shared) fail('MAPLE_ALREADY_SHARED', '今日已完成店铺分享');
        const reply = await sendMapleOperate(state.activityId, 'share');
        const rsp = reply.maple_market_share;
        const rewards = rsp?.seed && toNum(rsp.seed.count) > 0 ? [rewardItemDto(rsp.seed)] : [];
        // 严格脱敏：不向浏览器暴露 ark 分享凭据（share_key / share_open_id / ark_biz_param）
        const shareResult = {
            boostAdded: Math.max(0, toNum(rsp?.boost_added)),
            finalPrice: Math.max(0, toNum(rsp?.final_price)),
            firstShare: rsp?.first_share === true,
        };
        return { activity: await getMapleMarketActivity(), rewards, shareResult };
    }

    if (action === 'claimCommission') {
        if (!state.commission.canClaim) fail('MAPLE_NO_COMMISSION', '当前没有可领取的铺子分红');
        const reply = await sendMapleOperate(state.activityId, 'claimCommission');
        const rsp = reply.maple_market_claim_commission;
        const rewards: any[] = [];
        if (toNum(rsp?.activity_coin) > 0) rewards.push(itemDto(config.activityCoinItemId, rsp.activity_coin));
        if (toNum(rsp?.gold) > 0) rewards.push(itemDto(1001, rsp.gold));
        return { activity: await getMapleMarketActivity({ includeLogs: true }), rewards };
    }

    if (action === 'sell') {
        if (!state.canTrade) fail('MAPLE_MARKET_SETTLING', '活动已进入结算期，铺子已打烊');
        const selfGid = toNum(state.selfGid);
        const targetGid = input?.targetGid ? positiveInt(input.targetGid, 'INVALID_TARGET_GID', '目标铺子 GID') : selfGid;
        if (!targetGid) fail('INVALID_TARGET_GID', '缺少有效的目标铺子 GID');
        const sellCount = positiveInt(input?.count, 'INVALID_SELL_COUNT', '售卖数量');
        if (sellCount > state.items.crop.count) {
            fail('INSUFFICIENT_MAPLE_CROP', `可售${state.items.crop.name}不足（当前可用 ${state.items.crop.count}）`);
        }
        const isSelf = targetGid === selfGid;
        if (!state.shop || String(state.shop.targetGid) !== String(targetGid)) {
            fail('MAPLE_SHOP_UNAVAILABLE', '未能获取目标铺子报价，请刷新后重试');
        }
        if (!isSelf) {
            if (!state.shop.canSell) {
                fail('MAPLE_FRIEND_SELL_FORBIDDEN', '该好友铺子需从游戏内好友分享卡片进入后方可售卖');
            }
            if (state.shop.remainQuota <= 0) {
                fail('MAPLE_SHOP_QUOTA_FULL', '对方铺子今日收购额度已满');
            }
            if (sellCount > state.shop.remainQuota) {
                fail('MAPLE_SHOP_QUOTA_EXCEEDED', `超过对方铺子今日剩余收购额度（剩余 ${state.shop.remainQuota}）`);
            }
        }
        const reply = await sendMapleOperate(state.activityId, 'sell', {
            target_gid: targetGid,
            sell_count: sellCount,
        });
        const rsp = reply.maple_market_sell;
        const rewards: any[] = [];
        if (toNum(rsp?.activity_coin_income) > 0) rewards.push(itemDto(config.activityCoinItemId, rsp.activity_coin_income));
        if (toNum(rsp?.income_gold) > 0) rewards.push(itemDto(1001, rsp.income_gold));
        return {
            activity: await getMapleMarketActivity({ viewShopGid: isSelf ? undefined : targetGid }),
            rewards,
            sellResult: {
                soldCount: toNum(rsp?.sold_count),
                finalPrice: toNum(rsp?.final_price),
                coinIncome: toNum(rsp?.activity_coin_income),
                remainQuota: toNum(rsp?.remain_quota),
            },
        };
    }

    if (action === 'exchange') {
        const goodsId = positiveInt(input?.goodsId, 'INVALID_GOODS_ID', '兑换商品 ID');
        const count = positiveInt(input?.count ?? 1, 'INVALID_EXCHANGE_COUNT', '兑换数量');
        if (count > 999) fail('INVALID_EXCHANGE_COUNT', '单次兑换数量不能超过 999');
        const good = state.goods.find((entry: any) => entry.id === goodsId);
        if (!good) fail('GOODS_NOT_FOUND', '未找到对应的集市兑换商品');
        if (!good.unlocked) fail('GOODS_LOCKED', `该商品将在活动第 ${good.openDay} 天开放`);
        if (good.soldOut || (good.remaining !== null && count > good.remaining)) {
            fail('PURCHASE_LIMIT_EXCEEDED', '兑换数量超过剩余限购次数');
        }
        const totalCost = good.price * count;
        if (!Number.isSafeInteger(totalCost) || state.items.coin.count < totalCost) {
            fail('INSUFFICIENT_BALANCE', `福气币余额不足（需要 ${totalCost}，当前 ${state.items.coin.count}）`);
        }
        const reply = await sendMapleOperate(state.activityId, 'exchange', {
            goods_id: goodsId,
            exchange_count: count,
        });
        const rsp = reply.maple_market_exchange;
        const rewards = (rsp?.items || []).map(rewardItemDto);
        return {
            activity: await getMapleMarketActivity(),
            rewards,
        };
    }

    fail('INVALID_MAPLE_ACTION', `不支持的以薯换福操作: ${action}`);
}

async function scanFriendShopsInternal(input: any = {}) {
    const { entry } = await fetchRawMapleEntry();
    const head = entry.head;
    const activityId = String(head.id || DEFAULT_ACTIVITY_ID);
    const nowSec = getServerTimeSec();
    const endTimeSec = toNum(head.end_time);
    const settleStartSec = toNum(head.settle_start_time);
    const status = toNum(head.status);
    const isSettling = status === 3 || (settleStartSec > 0 && nowSec >= settleStartSec && (endTimeSec <= 0 || nowSec < endTimeSec));
    if (status !== 1 || isSettling || (endTimeSec > 0 && nowSec >= endTimeSec)) {
        fail('MAPLE_MARKET_SETTLING', '当前不在铺子营业期，无法扫描好友报价');
    }

    const selfGid = toNum(getUserState()?.gid);
    let candidateFriends: Array<{ gid: number; name?: string; avatarUrl?: string }> = [];
    if (Array.isArray(input?.gids) && input.gids.length > 0) {
        candidateFriends = input.gids
            .map((g: unknown) => toNum(g))
            .filter((g: number) => g > 0 && g !== selfGid)
            .slice(0, 25)
            .map((gid: number) => ({ gid }));
    } else {
        try {
            const friendService = require('./friend');
            const cached = friendService.getFriendsListCacheOnly?.() || [];
            const list = Array.isArray(cached) && cached.length > 0
                ? cached
                : await friendService.getFriendsList?.(false, false, false) || [];
            candidateFriends = list
                .map((f: any) => ({
                    gid: toNum(f?.gid),
                    name: String(f?.name || f?.remark || ''),
                    avatarUrl: String(f?.avatarUrl || f?.avatar_url || ''),
                }))
                .filter((f: any) => f.gid > 0 && f.gid !== selfGid)
                .slice(0, Math.min(25, Math.max(1, toNum(input?.limit) || 15)));
        } catch {
            candidateFriends = [];
        }
    }

    const shops: any[] = [];
    for (const friend of candidateFriends) {
        try {
            const reply = await sendMapleOperate(activityId, 'getShop', { target_gid: friend.gid });
            const dto = formatShopDto(reply.maple_market_get_shop, friend.gid, selfGid);
            if (dto && dto.finalPrice > 0) {
                if (!dto.owner?.name && friend.name) {
                    dto.owner = {
                        gid: String(friend.gid),
                        name: friend.name,
                        avatar: friend.avatarUrl || '',
                        level: dto.owner?.level || 0,
                    };
                }
                shops.push(dto);
            }
        } catch {
            // 单个好友未开启活动或查询失败时跳过
        }
    }
    shops.sort((a, b) => b.finalPrice - a.finalPrice || b.remainQuota - a.remainQuota);
    return { shops, scannedCount: candidateFriends.length };
}

function operateMapleMarketActivity(action: string, input: any = {}): Promise<any> {
    const pending = mutationTail.then(() => performMapleOperation(action, input));
    mutationTail = pending.catch(() => {});
    return pending;
}

interface MapleAutomationOptions {
    force?: boolean;
    autoRewards?: boolean;
    autoSell?: boolean;
}

async function runMapleMarketAutomation(options: MapleAutomationOptions = {}): Promise<void> {
    const autoRewards = options.autoRewards !== false;
    const autoSell = options.autoSell === true;
    if (!autoRewards && !autoSell) return;

    const today = getSystemDateKey();
    if (!options.force && unavailableDateKey === today) return;

    try {
        const { entry } = await fetchRawMapleEntry();
        const head = entry.head;
        const body = entry.maple_market || {};
        const nowSec = getServerTimeSec();
        const startTimeSec = toNum(head.start_time);
        const endTimeSec = toNum(head.end_time);
        const settleStartSec = toNum(head.settle_start_time);
        const status = toNum(head.status);
        const active = (status === 1 || status === 3)
            && (startTimeSec <= 0 || nowSec >= startTimeSec)
            && (endTimeSec <= 0 || nowSec < endTimeSec);
        if (!active) {
            unavailableDateKey = today;
            return;
        }
        const isSettling = status === 3 || (settleStartSec > 0 && nowSec >= settleStartSec);
        const canTrade = !isSettling && status === 1;

        if (autoRewards) {
            if (canTrade && body.daily_state?.seed_claimed !== true) {
                const seedReply = await operateMapleMarketActivity('claimSeed');
                const gained = seedReply?.rewards?.[0]?.count || config.baseSeedCount;
                recordOperation('taskClaim', 1);
                log('活动', `以薯换福：自动领取每日红薯种子 ×${gained}`, {
                    module: 'task',
                    event: 'maple_market_daily',
                    result: 'ok',
                });
            }

            if (canTrade && body.daily_state?.shared !== true) {
                const shareReply = await operateMapleMarketActivity('share');
                const seedCount = shareReply?.rewards?.[0]?.count || 0;
                const boost = shareReply?.shareResult?.boostAdded || 0;
                const finalPrice = shareReply?.shareResult?.finalPrice || 0;
                const boostDesc = boost > 0 ? `，收购价暴击 +${boost}（现价 ${finalPrice}）` : '';
                const seedDesc = seedCount > 0 ? `，获得红薯种子 ×${seedCount}` : '';
                log('活动', `以薯换福：完成每日店铺分享${seedDesc}${boostDesc}`, {
                    module: 'task',
                    event: 'maple_market_daily',
                    result: 'ok',
                });
            }

            if (toNum(body.pending_commission_count) > 0) {
                const commReply = await operateMapleMarketActivity('claimCommission');
                const coinGain = commReply?.rewards?.find((r: any) => r.id === config.activityCoinItemId)?.count || 0;
                log('活动', `以薯换福：自动领取铺子分红福气币 ×${coinGain}`, {
                    module: 'task',
                    event: 'maple_market_daily',
                    result: 'ok',
                });
            }
        }

        if (autoSell && canTrade) {
            const bagCounts = await readBagCounts();
            if (bagCounts.cropAvailable > 0) {
                const sellReply = await operateMapleMarketActivity('sell', { count: bagCounts.cropAvailable });
                const sold = sellReply?.sellResult?.soldCount || bagCounts.cropAvailable;
                const coinIncome = sellReply?.sellResult?.coinIncome || 0;
                const finalPrice = sellReply?.sellResult?.finalPrice || 0;
                recordOperation('sell', 1);
                log('活动', `以薯换福：自动在自家铺子售出未上锁蜜薯 ×${sold}（单价 ${finalPrice}，获福气币 ×${coinIncome}）`, {
                    module: 'task',
                    event: 'maple_market_daily',
                    result: 'ok',
                });
            }
        }
    } catch (error: any) {
        if (error?.code === 'MAPLE_MARKET_UNAVAILABLE') {
            unavailableDateKey = today;
            return;
        }
        logWarn('活动', `以薯换福自动化巡检失败: ${error?.message || error}`);
    }
}

async function performDailyMapleMarketAutomation(force = false): Promise<void> {
    await runMapleMarketAutomation({ force, autoRewards: true, autoSell: false });
}

module.exports = {
    getMapleMarketActivity,
    operateMapleMarketActivity,
    runMapleMarketAutomation,
    performDailyMapleMarketAutomation,
};
