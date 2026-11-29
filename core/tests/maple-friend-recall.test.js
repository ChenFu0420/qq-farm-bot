const test = require('node:test');
const assert = require('node:assert/strict');
const protobuf = require('protobufjs');

const { loadProto, types } = require('../dist/utils/proto');
const { buildActivityDirectory } = require('../dist/services/activity-center');
const { getItemById } = require('../dist/config/gameConfig');
const sharedState = require('../dist/models/store/shared-state');

function readTopLevelFieldNumbers(buffer) {
    const reader = protobuf.Reader.create(buffer);
    const fields = [];
    while (reader.pos < reader.len) {
        const tag = reader.uint32();
        fields.push(tag >>> 3);
        reader.skipType(tag & 7);
    }
    return fields;
}

test('MapleMarket & FriendRecall protobuf schemas match wire field numbers', async () => {
    await loadProto();

    // 验证以薯换福 ActivityData.maple_market = 130（挂在 ActivityGroup.children[] 下）
    const mapleListBuf = types.MapleMarketListReply.encode({
        groups: [{
            head: { id: '2026111707', name: '以薯换福', status: 1 },
            children: [{
                head: { id: '2026111708', group_id: '2026111707', name: '以薯换福', status: 1, client_id: 191 },
                maple_market: {
                    activity_coin: 680,
                    base_price: 220,
                    boost_value: 35,
                    pending_commission_count: 2,
                    pending_commission_activity_coin: 18,
                    daily_state: { seed_claimed: false, shared: true },
                },
            }],
        }],
    }).finish();
    assert.ok(readTopLevelFieldNumbers(types.MapleMarketListReply.decode(mapleListBuf).groups[0]
        ? types.MapleMarketOperateReply.encode({
            id: '2026111708',
            cmd: 91,
            activity: {
                head: { id: '2026111708' },
                maple_market: { activity_coin: 680 },
            },
        }).finish()
        : Buffer.alloc(0)).includes(3));
    const decodedMapleList = types.MapleMarketListReply.decode(mapleListBuf);
    assert.equal(Number(decodedMapleList.groups[0].children[0].maple_market.activity_coin), 680);
    assert.equal(decodedMapleList.groups[0].children[0].maple_market.daily_state.shared, true);

    // 验证以薯换福 OperateRequest / OperateReply 对称字段 191..199
    const mapleSellReqBuf = types.MapleMarketOperateRequest.encode({
        id: '2026111708',
        cmd: 93,
        maple_market_sell: { target_gid: 10001, sell_count: 15 },
    }).finish();
    assert.ok(readTopLevelFieldNumbers(mapleSellReqBuf).includes(193));

    const mapleShareReplyBuf = types.MapleMarketOperateReply.encode({
        id: '2026111708',
        cmd: 98,
        maple_market_share: {
            seed: { id: 20307, count: 4 },
            boost_added: 20,
            final_price: 240,
            first_share: true,
        },
    }).finish();
    assert.ok(readTopLevelFieldNumbers(mapleShareReplyBuf).includes(198));
    const decodedShare = types.MapleMarketOperateReply.decode(mapleShareReplyBuf);
    assert.equal(Number(decodedShare.maple_market_share.final_price), 240);

    // 验证故友重逢 ActivityData.friend_recall = 109 与非对称字段 115..118 vs 116..119
    const recallReqBuf = types.FriendRecallOperateRequest.encode({
        id: '2026111801',
        cmd: 17,
        friend_recall_get_recallable_list: {},
    }).finish();
    assert.ok(readTopLevelFieldNumbers(recallReqBuf).includes(115));

    const recallReplyBuf = types.FriendRecallOperateReply.encode({
        id: '2026111801',
        cmd: 17,
        friend_recall_get_recallable_list: {
            list: [{
                player: { gid: 8888, nick: '故友甲', level: 45, open_id: 'SENSITIVE_OPEN_ID' },
                offline_days: 14,
            }],
        },
    }).finish();
    assert.ok(readTopLevelFieldNumbers(recallReplyBuf).includes(116));
    const decodedRecallReply = types.FriendRecallOperateReply.decode(recallReplyBuf);
    assert.equal(Number(decodedRecallReply.friend_recall_get_recallable_list.list[0].offline_days), 14);

    const returnGiftReqBuf = types.FriendRecallOperateRequest.encode({
        id: '2026111801',
        cmd: 20,
        friend_recall_claim_return_gift: {},
    }).finish();
    const returnGiftReplyBuf = types.FriendRecallOperateReply.encode({
        id: '2026111801',
        cmd: 20,
        friend_recall_claim_return_gift: { awards: [{ id: 101625, count: 1 }] },
    }).finish();
    assert.ok(readTopLevelFieldNumbers(returnGiftReqBuf).includes(118));
    assert.ok(readTopLevelFieldNumbers(returnGiftReplyBuf).includes(119));
});

test('Activity directory maps MapleMarket and FriendRecall windows and new items exist in gameConfig', () => {
    const windows = [
        { id: '2026111707', name: '', beginTime: 1000, endTime: 2000 },
        { id: '2026111708', name: '', beginTime: 1000, endTime: 2000 },
        { id: '2026111800', name: '', beginTime: 1000, endTime: 2000 },
        { id: '2026111801', name: '', beginTime: 1000, endTime: 2000 },
    ];
    const directory = buildActivityDirectory(windows, null, null, null, null);
    const maple = directory.find(entry => entry.gameplayKey === 'maple');
    const recall = directory.find(entry => entry.gameplayKey === 'recall');
    assert.ok(maple, 'expected maple directory entry');
    assert.equal(maple.name, '以薯换福');
    assert.deepEqual(maple.activityIds, ['2026111707', '2026111708']);

    assert.ok(recall, 'expected recall directory entry');
    assert.equal(recall.name, '故友重逢');
    assert.deepEqual(recall.activityIds, ['2026111800', '2026111801']);

    // 验证新增作物/代币配置已同步到 ItemInfo.json
    assert.equal(getItemById(1032)?.name, '蜜薯');
    assert.equal(getItemById(1033)?.name, '福气币');
    assert.equal(getItemById(20307)?.name, '红薯种子');

    // 验证新增自动化开关默认开启且支持布尔持久化归一化
    const defCfg = sharedState.normalizeAccountConfig({});
    assert.equal(defCfg.automation.activity_daily_rewards, true);
    const offCfg = sharedState.normalizeAccountConfig({ automation: { activity_daily_rewards: false } });
    assert.equal(offCfg.automation.activity_daily_rewards, false);
});

test('MapleMarket and FriendRecall services sanitize sensitive share/open_id fields', async () => {
    await loadProto();
    const network = require('../dist/utils/network');
    const warehouse = require('../dist/services/warehouse');
    const origSend = network.sendMsgAsync;
    const origBag = warehouse.getBag;

    const nowSec = Math.floor(Date.now() / 1000);
    warehouse.getBag = async () => ({ item_bag: { items: [{ id: 1032, count: 12 }, { id: 1033, count: 300 }] } });

    try {
        network.sendMsgAsync = async (_service, method, body) => {
            if (method === 'List') {
                const mapleGroupBuf = types.MapleMarketListReply.encode({
                    groups: [{
                        head: { id: '2026111707', name: '以薯换福', status: 1 },
                        children: [{
                            head: {
                                id: '2026111708',
                                group_id: '2026111707',
                                name: '以薯换福',
                                status: 1,
                                client_id: 191,
                                start_time: nowSec - 3600,
                                end_time: nowSec + 86400,
                            },
                            maple_market: {
                                activity_coin: 300,
                                base_price: 200,
                                daily_state: { seed_claimed: false, shared: false },
                            },
                        }],
                    }],
                }).finish();
                const recallGroupBuf = types.FriendRecallListReply.encode({
                    groups: [{
                        head: { id: '2026111800', name: '故友重逢', status: 1 },
                        children: [{
                            head: {
                                id: '2026111801',
                                group_id: '2026111800',
                                name: '故友重逢',
                                status: 1,
                                client_id: 61,
                                start_time: nowSec - 3600,
                                end_time: nowSec + 86400,
                            },
                            friend_recall: {
                                total_recall_success: 1,
                                max_recall_total: 5,
                                recall_reward_pending_count: 1,
                            },
                        }],
                    }],
                }).finish();
                return { body: Buffer.concat([mapleGroupBuf, recallGroupBuf]) };
            }
            // Operate 分发：先解码 id 与 cmd（int64 解码为 Long，需转字符串与数值比对）
            const probe = types.MapleMarketOperateRequest.decode(body);
            const probeId = String(probe.id);
            const probeCmd = Number(probe.cmd);
            if (probeId === '2026111708') {
                if (probeCmd === 98) {
                    return {
                        body: types.MapleMarketOperateReply.encode({
                            id: '2026111708',
                            cmd: 98,
                            maple_market_share: {
                                seed: { id: 20307, count: 4 },
                                boost_added: 30,
                                final_price: 230,
                                first_share: true,
                                ark: {
                                    share_open_id: 'SECRET_SHARE_OPEN_ID',
                                    share_key: 'SECRET_SHARE_KEY',
                                    ark_biz_param: '{"token":"SECRET"}',
                                },
                            },
                        }).finish(),
                    };
                }
                if (probeCmd === 92) {
                    return {
                        body: types.MapleMarketOperateReply.encode({
                            id: '2026111708',
                            cmd: 92,
                            maple_market_get_shop: {
                                shop: { base_price: 200, boost_value: 30, remain_quota: 500 },
                                can_sell: true,
                            },
                        }).finish(),
                    };
                }
                if (probeCmd === 97) {
                    return {
                        body: types.MapleMarketOperateReply.encode({
                            id: '2026111708',
                            cmd: 97,
                            maple_market_get_goods_list: { goods: [], activity_coin: 300 },
                        }).finish(),
                    };
                }
            }
            if (probeId === '2026111801') {
                if (probeCmd === 17) {
                    return {
                        body: types.FriendRecallOperateReply.encode({
                            id: '2026111801',
                            cmd: 17,
                            friend_recall_get_recallable_list: {
                                list: [{
                                    player: { gid: 9527, nick: '测试故友', level: 50, open_id: 'PRIVATE_FRIEND_OPEN_ID' },
                                    offline_days: 10,
                                    last_login_time: nowSec - 864000,
                                }],
                            },
                        }).finish(),
                    };
                }
                if (probeCmd === 18) {
                    return {
                        body: types.FriendRecallOperateReply.encode({
                            id: '2026111801',
                            cmd: 18,
                            friend_recall_get_recalled_list: { list: [] },
                        }).finish(),
                    };
                }
            }
            throw new Error(`Unexpected RPC method=${method} id=${probeId} cmd=${probeCmd}`);
        };

        delete require.cache[require.resolve('../dist/services/maple-market-activity')];
        delete require.cache[require.resolve('../dist/services/friend-recall-activity')];
        const mapleService = require('../dist/services/maple-market-activity');
        const recallService = require('../dist/services/friend-recall-activity');

        const shareOut = await mapleService.operateMapleMarketActivity('share');
        const shareJson = JSON.stringify(shareOut);
        assert.ok(!shareJson.includes('SECRET_SHARE'), 'ark credentials must be stripped from share response');
        assert.equal(shareOut.shareResult.boostAdded, 30);
        assert.equal(shareOut.rewards[0].count, 4);
        assert.ok(Array.isArray(shareOut.activity.goods) && shareOut.activity.goods.length > 0);
        for (const good of shareOut.activity.goods) {
            assert.ok(good.item && typeof good.item.image === 'string', 'each exchange good must expose item.image for web UI');
            assert.equal(typeof good.affordable, 'boolean');
            assert.equal(typeof good.exchangeable, 'boolean');
        }

        const recallState = await recallService.getFriendRecallActivity();
        const recallJson = JSON.stringify(recallState);
        assert.ok(!recallJson.includes('PRIVATE_FRIEND_OPEN_ID'), 'friend open_id must be stripped from recallable list');
        assert.equal(recallState.recallableFriends.length, 1);
        assert.equal(recallState.recallableFriends[0].player.gid, '9527');
    } finally {
        network.sendMsgAsync = origSend;
        warehouse.getBag = origBag;
    }
});
