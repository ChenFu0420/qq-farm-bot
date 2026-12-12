export {};

const { sendMsgAsync } = require('../utils/network');
const { types } = require('../utils/proto');
const { getServerTimeSec, getSystemDateKey, log, logWarn, toNum } = require('../utils/utils');
const { getItemById, getItemImageById } = require('../config/gameConfig');
const { recordOperation } = require('./stats');

const GROUP_ID = '2026111800';
const DEFAULT_ACTIVITY_ID = '2026111801';
const CLIENT_ID_FRIEND_RECALL = 61;
const BR_TAG_RE = /<br\s*\/?>/gi;
const HTML_TAG_RE = /<[^>]+>/g;
const LINE_SPLIT_RE = /\r?\n/;

// 注意：OperateRequest 的字段为 115..118，OperateReply 的字段为 116..119（已在 friend-recall.proto 中对齐同名属性）
const OPERATIONS = {
    getRecallableList: { cmd: 17, field: 'friend_recall_get_recallable_list' },
    getRecalledList: { cmd: 18, field: 'friend_recall_get_recalled_list' },
    claimRecallReward: { cmd: 19, field: 'friend_recall_claim_recall_reward' },
    claimReturnGift: { cmd: 20, field: 'friend_recall_claim_return_gift' },
} as const;

type FriendRecallOpKey = keyof typeof OPERATIONS;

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
    return itemDto(item?.id ?? item?.item_id ?? item?.itemId, item?.count ?? item?.num);
}

function cleanLines(lines: unknown): string[] {
    if (!Array.isArray(lines)) return [];
    return lines
        .map((line: unknown) => String(line || '').replace(BR_TAG_RE, '\n').replace(HTML_TAG_RE, '').trim())
        .flatMap((line: string) => line.split(LINE_SPLIT_RE))
        .map((line: string) => line.trim())
        .filter(Boolean);
}

function parseRecallDesc(descText: unknown): {
    rules: string[];
    buffRules: string[];
    buffList: Array<{ id: string; name: string; desc: string }>;
    assistReward: any | null;
    returnGiftRewards: any[];
} {
    const raw = String(descText || '').trim();
    if (!raw) {
        return { rules: [], buffRules: [], buffList: [], assistReward: null, returnGiftRewards: [] };
    }
    try {
        const parsed = JSON.parse(raw);
        const rules = cleanLines(parsed?.tips?.txt);
        const buffRules = cleanLines(parsed?.buffTips?.txt);
        const buffList = Array.isArray(parsed?.buffList)
            ? parsed.buffList.map((entry: any, idx: number) => (typeof entry === 'string'
                ? { id: String(idx + 1), name: entry, desc: '' }
                : {
                    id: String(entry?.id ?? idx + 1),
                    name: String(entry?.name || entry?.title || ''),
                    desc: String(entry?.desc || entry?.tips || entry?.txt || '').replace(HTML_TAG_RE, '').trim(),
                })).filter((entry: any) => entry.name || entry.desc)
            : [];
        const rawAssist = parsed?.recallReward || parsed?.assistReward;
        const assistReward = rawAssist && toNum(rawAssist.itemId ?? rawAssist.item_id) > 0
            ? itemDto(rawAssist.itemId ?? rawAssist.item_id, rawAssist.count || 1)
            : null;
        const rawReturnList = parsed?.returnGiftRewards || parsed?.return_gift_rewards;
        const returnGiftRewards = Array.isArray(rawReturnList)
            ? rawReturnList
                .filter((r: any) => toNum(r?.itemId ?? r?.item_id) > 0 && toNum(r?.count) > 0)
                .map((r: any) => itemDto(r.itemId ?? r.item_id, r.count))
            : [];
        return { rules, buffRules, buffList, assistReward, returnGiftRewards };
    } catch {
        return {
            rules: cleanLines(raw.split(LINE_SPLIT_RE)),
            buffRules: [],
            buffList: [],
            assistReward: null,
            returnGiftRewards: [],
        };
    }
}

function findRecallEntry(reply: any): { groupHead: any; entry: any } | null {
    for (const group of reply?.groups || []) {
        const gid = String(group?.head?.id || '');
        if (gid === DEFAULT_ACTIVITY_ID || toNum(group?.head?.client_id) === CLIENT_ID_FRIEND_RECALL || group?.friend_recall) {
            return { groupHead: group.head, entry: group };
        }
        for (const child of group?.children || []) {
            const cid = String(child?.head?.id || '');
            if (cid === DEFAULT_ACTIVITY_ID || toNum(child?.head?.client_id) === CLIENT_ID_FRIEND_RECALL || child?.friend_recall) {
                return { groupHead: group.head, entry: child };
            }
        }
    }
    return null;
}

async function fetchRawRecallEntry(): Promise<{ groupHead: any; entry: any }> {
    const body = types.ActivityListRequest.encode({ game_scene_id: 1 }).finish();
    const response = await sendMsgAsync('gamepb.activitypb.ActivityService', 'List', body);
    const decoded = types.FriendRecallListReply.decode(response.body);
    const found = findRecallEntry(decoded);
    if (!found?.entry?.head) {
        fail('FRIEND_RECALL_UNAVAILABLE', '故友重逢活动暂未开放或数据不可用');
    }
    return found;
}

async function sendRecallOperate(activityId: string, key: FriendRecallOpKey): Promise<any> {
    const op = OPERATIONS[key];
    const reqBody = types.FriendRecallOperateRequest.encode({
        id: activityId,
        cmd: op.cmd,
        [op.field]: {},
    }).finish();
    const response = await sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', reqBody);
    const reply = types.FriendRecallOperateReply.decode(response.body);
    if (String(reply.id) !== String(activityId) || toNum(reply.cmd) !== op.cmd || !reply[op.field]) {
        fail('FRIEND_RECALL_RESULT_UNKNOWN', '故友重逢操作回包未能确认，请刷新后核对');
    }
    return reply;
}

function playerDto(player: any): any {
    if (!player || toNum(player.gid) <= 0) return null;
    // 严格脱敏：不向前端暴露好友 open_id
    return {
        gid: String(toNum(player.gid)),
        name: String(player.nick || ''),
        avatar: String(player.avatar || ''),
        level: Math.max(0, toNum(player.level)),
    };
}

async function getFriendRecallActivity(options: { includeLists?: boolean } = {}) {
    const { groupHead, entry } = await fetchRawRecallEntry();
    const head = entry.head;
    const activityId = String(head.id || DEFAULT_ACTIVITY_ID);
    const recall = entry.friend_recall || {};
    const nowSec = getServerTimeSec();
    const startTimeSec = toNum(head.start_time || groupHead?.start_time);
    const endTimeSec = toNum(head.end_time || groupHead?.end_time);
    const status = toNum(head.status);
    const active = (status === 1 || status === 3)
        && (startTimeSec <= 0 || nowSec >= startTimeSec)
        && (endTimeSec <= 0 || nowSec < endTimeSec);

    const parsedDesc = parseRecallDesc(head.desc || groupHead?.desc);
    const pendingRecallItems = (recall.recall_reward_pending || []).map(rewardItemDto).filter((i: any) => i.id > 0 && i.count > 0);
    const pendingReturnItems = (recall.return_gift_pending || []).map(rewardItemDto).filter((i: any) => i.id > 0 && i.count > 0);

    const assistReward = pendingRecallItems[0] || parsedDesc.assistReward || itemDto(101626, 1);
    const returnGiftRewards = pendingReturnItems.length > 0
        ? pendingReturnItems
        : parsedDesc.returnGiftRewards.length > 0
            ? parsedDesc.returnGiftRewards
            : (toNum(recall.return_pack_id) > 0 ? [itemDto(recall.return_pack_id, 1)] : [itemDto(101625, 1)]);

    const totalRecallSuccess = Math.max(0, toNum(recall.total_recall_success));
    const maxRecallTotal = Math.max(0, toNum(recall.max_recall_total) || 5);
    const progressTarget = Math.max(1, toNum(recall.recall_success_reward_count) || 1);
    const progress = totalRecallSuccess % progressTarget;
    const recallRewardPendingCount = Math.max(0, toNum(recall.recall_reward_pending_count));
    const returnGiftPendingCount = Math.max(0, toNum(recall.return_gift_pending_count));
    const isReturner = recall.is_returner === true;
    const returnBuffExpireSec = Math.max(0, toNum(recall.return_buff_expire_time));
    const returnBuffValueBp = Math.max(0, toNum(recall.return_buff_value_bp));

    let recallableFriends: any[] = [];
    let recalledFriends: any[] = [];
    if (options.includeLists !== false && active) {
        try {
            const recallableReply = await sendRecallOperate(activityId, 'getRecallableList');
            const list = recallableReply.friend_recall_get_recallable_list?.list || [];
            recallableFriends = list
                .map((row: any) => ({
                    player: playerDto(row.player),
                    offlineDays: Math.max(0, toNum(row.offline_days)),
                    lastLoginTime: toNum(row.last_login_time) * 1000,
                }))
                .filter((row: any) => row.player)
                .sort((a: any, b: any) => a.offlineDays - b.offlineDays || Number(a.player.gid) - Number(b.player.gid));
        } catch {
            recallableFriends = [];
        }

        try {
            const recalledReply = await sendRecallOperate(activityId, 'getRecalledList');
            const list = recalledReply.friend_recall_get_recalled_list?.list || [];
            recalledFriends = list
                .map((row: any) => ({
                    player: playerDto(row.player),
                    recallTime: toNum(row.recall_time) * 1000,
                }))
                .filter((row: any) => row.player)
                .sort((a: any, b: any) => b.recallTime - a.recallTime);
        } catch {
            recalledFriends = [];
        }
    }

    return {
        groupId: String(head.group_id || GROUP_ID),
        activityId,
        title: String(head.name || groupHead?.name || '故友重逢'),
        icon: '/activity-assets/friend-recall/icon.png',
        serverTime: nowSec * 1000,
        startTime: startTimeSec * 1000,
        endTime: endTimeSec * 1000,
        active,
        rules: parsedDesc.rules,
        buffRules: parsedDesc.buffRules,
        recall: {
            totalSuccess: totalRecallSuccess,
            maxTotal: maxRecallTotal,
            limitReached: maxRecallTotal > 0 && totalRecallSuccess >= maxRecallTotal,
            progress,
            progressTarget,
            pendingCount: recallRewardPendingCount,
            pendingItems: pendingRecallItems,
            assistReward,
            dailyInviteCount: Math.max(0, toNum(recall.daily_invite_count)),
            dailyInviteLimit: Math.max(0, toNum(recall.daily_invite_limit)),
            dailyDropCount: Math.max(0, toNum(recall.daily_drop_count)),
            dailyDropLimit: Math.max(0, toNum(recall.daily_drop_limit)),
            canClaim: active && recallRewardPendingCount > 0,
        },
        returner: {
            isReturner,
            returnLoginTime: toNum(recall.return_login_time) * 1000,
            buffExpireTime: returnBuffExpireSec * 1000,
            buffActive: returnBuffExpireSec > nowSec,
            buffValueBp: returnBuffValueBp,
            buffPercent: returnBuffValueBp > 0 ? Math.round(returnBuffValueBp / 100) : 20,
            buffList: parsedDesc.buffList,
            recalledBy: playerDto(recall.recalled_by),
            pendingCount: returnGiftPendingCount,
            rewards: returnGiftRewards,
            canClaim: active && isReturner && returnGiftPendingCount > 0,
        },
        recallableFriends,
        recalledFriends,
    };
}

async function performRecallOperation(action: string) {
    const state = await getFriendRecallActivity({ includeLists: false });
    if (!state.active) fail('FRIEND_RECALL_ENDED', '故友重逢尚未开始或已经结束');

    if (action === 'claimRecallReward') {
        if (!state.recall.canClaim) fail('RECALL_REWARD_UNAVAILABLE', '当前没有可领取的召回成功奖励');
        const reply = await sendRecallOperate(state.activityId, 'claimRecallReward');
        const awards = (reply.friend_recall_claim_recall_reward?.awards || []).map(rewardItemDto);
        return { activity: await getFriendRecallActivity(), rewards: awards };
    }

    if (action === 'claimReturnGift') {
        if (!state.returner.canClaim) fail('RETURN_GIFT_UNAVAILABLE', '当前没有可领取的回归专属礼包');
        const reply = await sendRecallOperate(state.activityId, 'claimReturnGift');
        const awards = (reply.friend_recall_claim_return_gift?.awards || []).map(rewardItemDto);
        return { activity: await getFriendRecallActivity(), rewards: awards };
    }

    fail('INVALID_FRIEND_RECALL_ACTION', `不支持的故友重逢操作: ${action}`);
}

function operateFriendRecallActivity(action: string) {
    const pending = mutationTail.then(() => performRecallOperation(action));
    mutationTail = pending.catch(() => {});
    return pending;
}

async function runFriendRecallAutomation(options: { force?: boolean; autoRewards?: boolean } = {}): Promise<void> {
    if (options.autoRewards === false) return;
    const today = getSystemDateKey();
    if (!options.force && unavailableDateKey === today) return;
    try {
        const state = await getFriendRecallActivity({ includeLists: false });
        if (!state.active) {
            unavailableDateKey = today;
            return;
        }
        if (state.recall.canClaim) {
            const res = await operateFriendRecallActivity('claimRecallReward');
            const summary = (res.rewards || []).map((r: any) => `${r.name}×${r.count}`).join('、') || '召回礼包';
            recordOperation('taskClaim', 1);
            log('活动', `故友重逢：自动领取召回奖励（${summary}）`, {
                module: 'task',
                event: 'friend_recall_daily',
                result: 'ok',
            });
        }
        if (state.returner.canClaim) {
            const res = await operateFriendRecallActivity('claimReturnGift');
            const summary = (res.rewards || []).map((r: any) => `${r.name}×${r.count}`).join('、') || '回归专属礼包';
            recordOperation('taskClaim', 1);
            log('活动', `故友重逢：自动领取回归专属礼包（${summary}）`, {
                module: 'task',
                event: 'friend_recall_daily',
                result: 'ok',
            });
        }
    } catch (error: any) {
        if (error?.code === 'FRIEND_RECALL_UNAVAILABLE') {
            unavailableDateKey = today;
            return;
        }
        logWarn('活动', `故友重逢奖励检测失败: ${error?.message || error}`);
    }
}

async function performDailyFriendRecallAutomation(force = false): Promise<void> {
    await runFriendRecallAutomation({ force, autoRewards: true });
}

module.exports = {
    getFriendRecallActivity,
    operateFriendRecallActivity,
    runFriendRecallAutomation,
    performDailyFriendRecallAutomation,
};
