import travelBundle from '../activity-data/travel-202612.json';

export {};

const { sendMsgAsync } = require('../utils/network');
const { types } = require('../utils/proto');
const { log, logWarn, toNum } = require('../utils/utils');
const { getItemById, getItemImageById } = require('../config/gameConfig');
const { recordOperation } = require('./stats');

const POSITIVE_INT_RE = /^[1-9]\d*$/;
const RELATION_MAP = new Map<number, any>(travelBundle.closeFriend.relations.map((r: any) => [r.relationType, r]));
const LEVEL_LIST = travelBundle.closeFriend.levels;

let mutationTail: Promise<any> = Promise.resolve();
const APPLICATION_TYPE_DISSOLVE = 2;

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

function relationName(relationType: number): string {
    return RELATION_MAP.get(relationType)?.name || '密友';
}

function nextLevelNeed(level: number): number {
    const next = LEVEL_LIST.find((l: any) => l.level === level + 1);
    return next ? next.intimacyNeed : (LEVEL_LIST.at(-1)?.intimacyNeed || 0);
}

async function getCloseFriendState(options: { includeCandidates?: boolean } = {}) {
    const listReq = types.CloseFriendGetCloseFriendsRequest.encode({ gids: [] }).finish();
    const listRes = await sendMsgAsync('gamepb.closefriendpb.CloseFriendService', 'GetCloseFriends', listReq);
    const listReply = types.CloseFriendGetCloseFriendsReply.decode(listRes.body);

    const friends = (listReply.close_friends || []).map((f: any) => {
        const relType = toNum(f.relation_type);
        const level = Math.max(0, toNum(f.level));
        return {
            gid: String(toNum(f.gid)),
            relationType: relType,
            relationName: relationName(relType),
            name: String(f.name || ''),
            avatar: String(f.avatar_url || ''),
            remark: String(f.remark || ''),
            level,
            intimacy: Math.max(0, toNum(f.intimacy)),
            nextLevelNeed: nextLevelNeed(level),
            weekIntimacyRemain: Math.max(0, toNum(f.week_intimacy_remain)),
            rewardClaimable: f.reward_claimable === true,
            playerLevel: Math.max(0, toNum(f.player_level)),
            socialStats: {
                closeFriendDays: Math.max(0, toNum(f.social_stats?.close_friend_days)),
                totalSteal: Math.max(0, toNum(f.social_stats?.total_steal_item_num)),
                totalHelp: Math.max(0, toNum(f.social_stats?.total_help_count)),
                totalPutSocial: Math.max(0, toNum(f.social_stats?.total_put_social_item_count)),
            },
            privilege: {
                disableHelpPlant: f.privilege_setting?.disable_help_plant === true,
                disableHelpHarvest: f.privilege_setting?.disable_help_harvest === true,
            },
        };
    }).sort((a: any, b: any) => b.level - a.level || b.intimacy - a.intimacy);

    let rewardRecords: any[] = [];
    let interactRecords: any[] = [];
    let hasReward = false;
    try {
        const intReq = types.CloseFriendGetCloseFriendInteractionsRequest.encode({ global_scene_id: 1 }).finish();
        const intRes = await sendMsgAsync('gamepb.closefriendpb.CloseFriendService', 'GetCloseFriendInteractions', intReq);
        const intReply = types.CloseFriendGetCloseFriendInteractionsReply.decode(intRes.body);
        hasReward = intReply.has_reward === true;
        rewardRecords = (intReply.reward_record || []).map((r: any) => ({
            gid: String(toNum(r.user_info?.gid)),
            name: String(r.user_info?.op_nickname || ''),
            avatar: String(r.user_info?.op_avatar_url || ''),
            relationType: toNum(r.user_info?.intimacy_relation?.relation_type),
            relationName: relationName(toNum(r.user_info?.intimacy_relation?.relation_type)),
            oldLevel: Math.max(0, toNum(r.old_level)),
            newLevel: Math.max(0, toNum(r.new_level)),
            recordTime: toNum(r.record_time) * 1000,
        })).filter((r: any) => Number(r.gid) > 0 && r.newLevel > r.oldLevel);

        interactRecords = (intReply.records || []).slice(0, 20).map((r: any) => ({
            gid: String(toNum(r.user_info?.gid)),
            name: String(r.user_info?.op_nickname || ''),
            avatar: String(r.user_info?.op_avatar_url || ''),
            time: toNum(r.time) * 1000,
            interactType: toNum(r.interact_type),
            count: Math.max(0, toNum(r.count)),
            coinValue: Math.max(0, toNum(r.help_plant_coin_value)),
        }));
    } catch {
        // 互动记录拉取失败时保留主列表
    }

    let applications: any[] = [];
    try {
        const appRes = await sendMsgAsync('gamepb.closefriendpb.CloseFriendService', 'GetCloseFriendApplications', types.CloseFriendGetCloseFriendApplicationsRequest.encode({}).finish());
        const appReply = types.CloseFriendGetCloseFriendApplicationsReply.decode(appRes.body);
        applications = (appReply.applications || []).map((a: any) => ({
            gid: String(toNum(a.gid)),
            name: String(a.name || ''),
            avatar: String(a.avatar_url || ''),
            applyType: toNum(a.apply_type),
            relationType: toNum(a.relation_type),
            relationName: relationName(toNum(a.relation_type)),
            appliedAt: toNum(a.applied_at) * 1000,
            playerLevel: Math.max(0, toNum(a.player_level)),
        })).filter((a: any) => Number(a.gid) > 0);
    } catch {
        applications = [];
    }

    let candidates: any[] = [];
    if (options.includeCandidates !== false) {
        try {
            const candRes = await sendMsgAsync('gamepb.closefriendpb.CloseFriendService', 'GetCloseFriendCandidates', types.CloseFriendGetCloseFriendCandidatesRequest.encode({}).finish());
            const candReply = types.CloseFriendGetCloseFriendCandidatesReply.decode(candRes.body);
            candidates = (candReply.candidates || []).map((c: any) => ({
                gid: String(toNum(c.gid)),
                name: String(c.name || ''),
                avatar: String(c.avatar_url || ''),
                intimacy: Math.max(0, toNum(c.intimacy)),
                applied: c.applied === true,
                playerLevel: Math.max(0, toNum(c.player_level)),
            })).filter((c: any) => Number(c.gid) > 0);
        } catch {
            candidates = [];
        }
    }

    return {
        isOpen: listReply.is_open !== false,
        hasReward: hasReward || rewardRecords.length > 0 || friends.some((f: any) => f.rewardClaimable),
        relations: travelBundle.closeFriend.relations,
        levels: LEVEL_LIST,
        friends,
        rewardRecords,
        applications,
        candidates,
        interactRecords,
    };
}

async function performCloseFriendOp(action: string, input: any = {}): Promise<any> {
    if (action === 'claimReward') {
        const rewards: any[] = [];
        if (input?.all === true) {
            const state = await getCloseFriendState({ includeCandidates: false });
            if (!state.rewardRecords.length) fail('CLOSE_FRIEND_NO_REWARD', '当前没有可领取的密友等级奖励');
            for (const rec of state.rewardRecords) {
                const req = types.CloseFriendClaimCloseFriendRewardRequest.encode({
                    gid: Number(rec.gid),
                    old_level: rec.oldLevel,
                    new_level: rec.newLevel,
                }).finish();
                const res = await sendMsgAsync('gamepb.closefriendpb.CloseFriendService', 'ClaimCloseFriendReward', req);
                const reply = types.CloseFriendClaimCloseFriendRewardReply.decode(res.body);
                rewards.push(...(reply.rewards || []).map(rewardItemDto));
            }
        } else {
            const gid = positiveInt(input?.gid, 'INVALID_GID', '好友 GID');
            const oldLevel = Math.max(0, toNum(input?.oldLevel));
            const newLevel = positiveInt(input?.newLevel, 'INVALID_LEVEL', '目标密友等级');
            const req = types.CloseFriendClaimCloseFriendRewardRequest.encode({
                gid,
                old_level: oldLevel,
                new_level: newLevel,
            }).finish();
            const res = await sendMsgAsync('gamepb.closefriendpb.CloseFriendService', 'ClaimCloseFriendReward', req);
            const reply = types.CloseFriendClaimCloseFriendRewardReply.decode(res.body);
            rewards.push(...(reply.rewards || []).map(rewardItemDto));
        }
        return { state: await getCloseFriendState(), rewards };
    }

    if (action === 'acceptApplication') {
        const gid = positiveInt(input?.gid, 'INVALID_GID', '好友 GID');
        const req = types.CloseFriendAcceptCloseFriendRequest.encode({ gid }).finish();
        const res = await sendMsgAsync('gamepb.closefriendpb.CloseFriendService', 'AcceptCloseFriend', req);
        types.CloseFriendAcceptCloseFriendReply.decode(res.body);
        return { state: await getCloseFriendState(), message: '已同意密友申请' };
    }

    if (action === 'rejectApplication') {
        const gid = positiveInt(input?.gid, 'INVALID_GID', '好友 GID');
        const req = types.CloseFriendRejectCloseFriendRequest.encode({ gid }).finish();
        const res = await sendMsgAsync('gamepb.closefriendpb.CloseFriendService', 'RejectCloseFriend', req);
        types.CloseFriendRejectCloseFriendReply.decode(res.body);
        return { state: await getCloseFriendState(), message: '已拒绝密友申请' };
    }

    if (action === 'apply') {
        const gid = positiveInt(input?.gid, 'INVALID_GID', '好友 GID');
        const relationType = positiveInt(input?.relationType ?? 4, 'INVALID_RELATION_TYPE', '密友关系类型');
        const req = types.CloseFriendApplyCloseFriendRequest.encode({ gid, relation_type: relationType }).finish();
        const res = await sendMsgAsync('gamepb.closefriendpb.CloseFriendService', 'ApplyCloseFriend', req);
        types.CloseFriendApplyCloseFriendReply.decode(res.body);
        return { state: await getCloseFriendState(), message: `已发送「${relationName(relationType)}」密友申请` };
    }

    if (action === 'setPrivilege') {
        const gid = positiveInt(input?.gid, 'INVALID_GID', '好友 GID');
        const req = types.CloseFriendSetCloseFriendPrivilegeSettingRequest.encode({
            gid,
            disable_help_plant: input?.disableHelpPlant === true,
            disable_help_harvest: input?.disableHelpHarvest === true,
        }).finish();
        const res = await sendMsgAsync('gamepb.closefriendpb.CloseFriendService', 'SetCloseFriendPrivilegeSetting', req);
        types.CloseFriendSetCloseFriendPrivilegeSettingReply.decode(res.body);
        return { state: await getCloseFriendState(), message: '已更新密友互助特权设置' };
    }

    fail('INVALID_CLOSE_FRIEND_ACTION', `不支持的密友操作: ${action}`);
}

function operateCloseFriend(action: string, input: any = {}): Promise<any> {
    const pending = mutationTail.then(() => performCloseFriendOp(action, input));
    mutationTail = pending.catch(() => {});
    return pending;
}

async function runCloseFriendAutomation(options: { autoRewards?: boolean; autoAccept?: boolean } = {}): Promise<void> {
    const autoRewards = options.autoRewards !== false;
    const autoAccept = options.autoAccept === true;
    if (!autoRewards && !autoAccept) return;

    try {
        const state = await getCloseFriendState({ includeCandidates: false });
        if (!state.isOpen) return;

        if (autoRewards && state.rewardRecords.length > 0) {
            const res = await operateCloseFriend('claimReward', { all: true });
            const summary = (res.rewards || []).map((r: any) => `${r.name}×${r.count}`).join('、') || '密友等级奖励';
            recordOperation('taskClaim', 1);
            log('活动', `密友系统：自动领取 ${state.rewardRecords.length} 项等级里程碑奖励（${summary}）`, {
                module: 'task',
                event: 'close_friend_daily',
                result: 'ok',
            });
        }

        if (autoAccept && state.applications.length > 0) {
            // 仅自动同意建交申请（applyType !== 2），绝不自动同意解除密友关系
            const establishApps = state.applications.filter((app: any) => app.applyType !== APPLICATION_TYPE_DISSOLVE);
            for (const app of establishApps) {
                try {
                    await operateCloseFriend('acceptApplication', { gid: app.gid });
                    log('活动', `密友系统：自动同意「${app.name || app.gid}」的${app.relationName}申请`, {
                        module: 'task',
                        event: 'close_friend_daily',
                        result: 'ok',
                    });
                } catch (err: any) {
                    logWarn('活动', `自动同意密友申请(${app.gid})跳过: ${err?.message || err}`);
                }
            }
        }
    } catch (error: any) {
        logWarn('活动', `密友系统自动化巡检失败: ${error?.message || error}`);
    }
}

async function performDailyCloseFriendAutomation(_force = false): Promise<void> {
    await runCloseFriendAutomation({ autoRewards: true, autoAccept: false });
}

module.exports = {
    getCloseFriendState,
    operateCloseFriend,
    runCloseFriendAutomation,
    performDailyCloseFriendAutomation,
};
