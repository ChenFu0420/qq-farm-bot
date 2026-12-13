const test = require('node:test');
const assert = require('node:assert/strict');
const protobuf = require('protobufjs');

const { loadProto, types } = require('../dist/utils/proto');
const { buildActivityDirectory } = require('../dist/services/activity-center');
const { getItemById } = require('../dist/config/gameConfig');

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

test('GrowthFund, Travel, CardBook and CloseFriend protobuf wire schemas match official tags', async () => {
    await loadProto();

    // 验证 GrowthFund OperateRequest (200/201) 与 OperateReply (176/200) 的非对称字段编号
    const gfClaimReq = types.GrowthFundOperateRequest.encode({
        id: '2026122501',
        cmd: 76,
        growth_fund_claim: { tier_id: 0 },
    }).finish();
    assert.ok(readTopLevelFieldNumbers(gfClaimReq).includes(200));

    const gfClaimRsp = types.GrowthFundOperateReply.encode({
        id: '2026122501',
        cmd: 76,
        growth_fund_claim: {
            claimed_tier_ids: [1, 2],
            awards: [{ id: 1005, count: 200 }],
        },
    }).finish();
    assert.ok(readTopLevelFieldNumbers(gfClaimRsp).includes(176));
    const decGfRsp = types.GrowthFundOperateReply.decode(gfClaimRsp);
    assert.deepEqual(decGfRsp.growth_fund_claim.claimed_tier_ids, [1, 2]);

    const gfBuyReq = types.GrowthFundOperateRequest.encode({
        id: '2026122501',
        cmd: 100,
        growth_fund_buy_exp: { diamond_count: 50 },
    }).finish();
    assert.ok(readTopLevelFieldNumbers(gfBuyReq).includes(201));

    // 验证 TravelDogsState map 兼容 wire 编解码与 TravelSummary 编解码
    const travelReplyBuf = types.TravelGetTravelInfoReply.encode({
        summary: {
            travel_profile: { level: 3, exp: 520 },
            travel_state: {
                phase: [{ dog_id: 90001, phase: 3 }],
                fatigue_until: [{ dog_id: 90001, fatigue_until: 0 }],
                travel_end_s: 1796000000,
            },
            initial_item: { pending: true, items: [{ id: 8010011, count: 2 }] },
            letters: [{ uid: 1001, letter_cfg_id: 1, items: [{ id: 1005, count: 20 }] }],
        },
    }).finish();
    const decTravel = types.TravelGetTravelInfoReply.decode(travelReplyBuf);
    assert.equal(Number(decTravel.summary.travel_profile.level), 3);
    assert.equal(Number(decTravel.summary.travel_state.phase[0].dog_id), 90001);
    assert.equal(Number(decTravel.summary.travel_state.phase[0].phase), 3);
    assert.equal(decTravel.summary.initial_item.pending, true);

    // 验证 CardBook 与 CloseFriend 编解码
    const cbBuf = types.CardBookGetCardBookReply.encode({
        cards: [{ card_id: 1700001, count: 2, is_new: true }],
        books: [{ book_id: 1, claimed_reward_ids: [1] }],
    }).finish();
    const decCb = types.CardBookGetCardBookReply.decode(cbBuf);
    assert.equal(Number(decCb.cards[0].card_id), 1700001);

    const cfBuf = types.CloseFriendGetCloseFriendsReply.encode({
        is_open: true,
        close_friends: [{ gid: 12345, relation_type: 4, name: '好农友', level: 2, intimacy: 450, reward_claimable: true }],
    }).finish();
    const decCf = types.CloseFriendGetCloseFriendsReply.decode(cfBuf);
    assert.equal(decCf.is_open, true);
    assert.equal(Number(decCf.close_friends[0].intimacy), 450);
});

test('Activity directory maps 川蜀纪行 2026122501 and synced ItemInfo preserves legacy + new items', () => {
    const directory = buildActivityDirectory([
        { id: '2026122501', name: '', beginTime: 1000, endTime: 2000 },
    ], null, null, null, null);
    const sichuan = directory.find(entry => entry.gameplayKey === 'sichuan');
    assert.ok(sichuan, 'expected sichuan directory entry');
    assert.equal(sichuan.name, '川蜀纪行');
    assert.deepEqual(sichuan.activityIds, ['2026122501']);

    // 验证新版川蜀物品与历史保留物品均存在
    assert.equal(getItemById(1009)?.name, '纪行之证');
    assert.equal(getItemById(1010)?.name, '卡牌碎片·川蜀');
    assert.equal(getItemById(1103)?.name, '探险经验');
    assert.equal(getItemById(20533)?.name, '金魔方种子');
    assert.ok(getItemById(101614), 'legacy item 101614 should be preserved');
});

test('Travel and CloseFriend daily automation claims battle pass, settle, letters, card rewards and close-friend milestones', async () => {
    await loadProto();
    const network = require('../dist/utils/network');
    const warehouse = require('../dist/services/warehouse');
    const origSend = network.sendMsgAsync;
    const origBag = warehouse.getBag;
    const userState = network.getUserState();
    const origGid = userState.gid;

    const nowSec = Math.floor(Date.now() / 1000);
    const calledMethods = [];
    warehouse.getBag = async () => ({
        item_bag: {
            items: [
                { id: 1009, count: 80 },
                { id: 1010, count: 25 },
                { id: 8010011, count: 3 },
            ],
        },
    });

    try {
        userState.gid = 100001;
        network.sendMsgAsync = async (service, method, body) => {
            calledMethods.push(`${service}.${method}`);
            if (service === 'gamepb.activitypb.ActivityService' && method === 'List') {
                return {
                    body: types.GrowthFundListReply.encode({
                        groups: [{
                            head: { id: '2026122500', name: '川蜀纪行', status: 1 },
                            children: [{
                                head: {
                                    id: '2026122501',
                                    group_id: '2026122500',
                                    name: '川蜀纪行',
                                    client_id: 194,
                                    status: 1,
                                    start_time: nowSec - 3600,
                                    end_time: nowSec + 86400,
                                },
                                growth_fund: {
                                    unlocked: false,
                                    score: 1200,
                                    level: 2,
                                    pass_type: 2,
                                    tiers: [{
                                        tier_id: 1,
                                        state: 2,
                                        free_claimed: false,
                                        paid_claimed: false,
                                        free_reward: [{ id: 206012, count: 1 }],
                                    }],
                                },
                            }],
                        }],
                    }).finish(),
                };
            }
            if (service === 'gamepb.activitypb.ActivityService' && method === 'Operate') {
                const req = types.GrowthFundOperateRequest.decode(body);
                return {
                    body: types.GrowthFundOperateReply.encode({
                        id: req.id,
                        cmd: req.cmd,
                        growth_fund_claim: { claimed_tier_ids: [1], awards: [{ id: 206012, count: 1 }] },
                    }).finish(),
                };
            }
            if (service === 'gamepb.travelpb.TravelService') {
                if (method === 'GetTravelInfo' || method === 'ClaimInitialItem') {
                    return {
                        body: types.TravelGetTravelInfoReply.encode({
                            summary: {
                                travel_profile: { level: 2, exp: 300 },
                                travel_state: { phase: [{ dog_id: 90001, phase: 3 }] },
                                initial_item: { pending: method === 'GetTravelInfo', items: [{ id: 8010011, count: 1 }] },
                                pending: { city_ids: [4010101], rewards: [{ type: 1, items: [{ item: { id: 1009, count: 10 } }] }] },
                                letters: [{ uid: 55, letter_cfg_id: 1, items: [{ id: 1005, count: 20 }] }],
                            },
                        }).finish(),
                    };
                }
                if (method === 'GetMap') return { body: types.TravelGetMapReply.encode({ cities: [] }).finish() };
                if (method === 'ClaimSettle') {
                    return {
                        body: types.TravelClaimSettleReply.encode({
                            claimed: { city_ids: [4010101], rewards: [{ type: 1, items: [{ item: { id: 1009, count: 10 } }] }] },
                        }).finish(),
                    };
                }
                if (method === 'ClaimLetter') {
                    return { body: types.TravelClaimLetterReply.encode({ items: [{ id: 1005, count: 20 }], unread_count: 0 }).finish() };
                }
                if (method === 'GetDiaries') return { body: types.TravelGetDiariesReply.encode({ diaries: [] }).finish() };
            }
            if (service === 'gamepb.cardbookpb.CardBookService') {
                if (method === 'GetCardBook') {
                    return {
                        body: types.CardBookGetCardBookReply.encode({
                            cards: [1700001, 1700002, 1700003, 1700004, 1700005].map(id => ({ card_id: id, count: 1 })),
                            books: [{ book_id: 1, claimed_reward_ids: [] }],
                        }).finish(),
                    };
                }
                if (method === 'GetDailyQuota') return { body: types.CardBookGetDailyQuotaReply.encode({ daily_gift_remaining: 3, daily_request_remaining: 1 }).finish() };
                if (method === 'GetCardInbox') {
                    return {
                        body: types.CardBookGetCardInboxReply.encode({
                            messages: [{ message_id: 'msg-1', type: 1, from_gid: 888, card_id: 1700006, sender_name: '好友A' }],
                        }).finish(),
                    };
                }
                if (method === 'ClaimBookProgressReward') {
                    return { body: types.CardBookClaimBookProgressRewardReply.encode({ rewards: [{ id: 1002, count: 200 }] }).finish() };
                }
                if (method === 'ClaimCardGift') {
                    return { body: types.CardBookClaimCardGiftReply.encode({ rewards: [{ id: 1700006, count: 1 }] }).finish() };
                }
            }
            if (service === 'gamepb.closefriendpb.CloseFriendService') {
                if (method === 'GetCloseFriends') {
                    return {
                        body: types.CloseFriendGetCloseFriendsReply.encode({
                            is_open: true,
                            close_friends: [{ gid: 777, relation_type: 2, name: '闺蜜', level: 2, intimacy: 500, reward_claimable: true }],
                        }).finish(),
                    };
                }
                if (method === 'GetCloseFriendInteractions') {
                    return {
                        body: types.CloseFriendGetCloseFriendInteractionsReply.encode({
                            has_reward: true,
                            reward_record: [{ user_info: { gid: 777, op_nickname: '闺蜜' }, old_level: 1, new_level: 2 }],
                        }).finish(),
                    };
                }
                if (method === 'GetCloseFriendApplications') return { body: types.CloseFriendGetCloseFriendApplicationsReply.encode({ applications: [] }).finish() };
                if (method === 'GetCloseFriendCandidates') return { body: types.CloseFriendGetCloseFriendCandidatesReply.encode({ candidates: [] }).finish() };
                if (method === 'ClaimCloseFriendReward') {
                    return { body: types.CloseFriendClaimCloseFriendRewardReply.encode({ rewards: [{ id: 2167, count: 1 }] }).finish() };
                }
            }
            throw new Error(`Unexpected RPC ${service}.${method}`);
        };

        delete require.cache[require.resolve('../dist/services/travel-activity')];
        delete require.cache[require.resolve('../dist/services/close-friend-activity')];
        const travelSvc = require('../dist/services/travel-activity');
        const cfSvc = require('../dist/services/close-friend-activity');

        await travelSvc.performDailyTravelAutomation(true);
        await cfSvc.performDailyCloseFriendAutomation(true);

        assert.ok(calledMethods.includes('gamepb.activitypb.ActivityService.Operate'));
        assert.ok(calledMethods.includes('gamepb.travelpb.TravelService.ClaimInitialItem'));
        assert.ok(calledMethods.includes('gamepb.travelpb.TravelService.ClaimSettle'));
        assert.ok(calledMethods.includes('gamepb.travelpb.TravelService.ClaimLetter'));
        assert.ok(calledMethods.includes('gamepb.cardbookpb.CardBookService.ClaimBookProgressReward'));
        assert.ok(calledMethods.includes('gamepb.cardbookpb.CardBookService.ClaimCardGift'));
        assert.ok(calledMethods.includes('gamepb.closefriendpb.CloseFriendService.ClaimCloseFriendReward'));
    } finally {
        userState.gid = origGid;
        network.sendMsgAsync = origSend;
        warehouse.getBag = origBag;
    }
});

test('Full automation executes travel auto-buy/dispatch, card fragment unlock, maple auto-sell and safe close-friend auto-accept', async () => {
    await loadProto();
    const sharedState = require('../dist/models/store/shared-state');
    const network = require('../dist/utils/network');
    const warehouse = require('../dist/services/warehouse');
    const origSend = network.sendMsgAsync;
    const origBag = warehouse.getBag;
    const userState = network.getUserState();
    const origGid = userState.gid;

    // 1. 校验自动化配置项默认值与边界归一化
    const defCfg = sharedState.normalizeAccountConfig({});
    assert.equal(defCfg.automation.activity_daily_rewards, true);
    assert.equal(defCfg.automation.activity_travel_auto_dispatch, true);
    assert.equal(defCfg.automation.activity_travel_auto_buy_food, false);
    assert.equal(defCfg.automation.activity_cardbook_auto_unlock, false);
    assert.equal(defCfg.automation.activity_maple_auto_sell, false);
    assert.equal(defCfg.automation.activity_close_friend_auto_accept, false);
    assert.equal(defCfg.automation.activity_check_minutes, 15);
    assert.equal(sharedState.normalizeAccountConfig({ automation: { activity_check_minutes: 1 } }).automation.activity_check_minutes, 5);
    assert.equal(sharedState.normalizeAccountConfig({ automation: { activity_check_minutes: 999 } }).automation.activity_check_minutes, 180);

    let foodBought = false;
    let fragmentCount = 12;
    let unlockedCardId = 0;
    let dispatchedReq = null;
    let soldCount = 0;
    const acceptedGids = [];
    const nowSec = Math.floor(Date.now() / 1000);

    warehouse.getBag = async () => ({
        item_bag: {
            items: [
                { id: 1010, count: fragmentCount },
                { id: 70110003, count: 1 }, // 小铜锅玩具
                ...(foodBought ? [{ id: 8010011, count: 1 }] : []),
                { id: 1032, count: 5, locked: false },
                { id: 1032, count: 9, locked: true },
            ],
        },
    });

    try {
        userState.gid = 100001;
        network.sendMsgAsync = async (service, method, body) => {
            if (service === 'gamepb.activitypb.ActivityService' && method === 'List') {
                return {
                    body: types.MapleMarketListReply.encode({
                        groups: [{
                            head: { id: '2026111707', name: '以薯换福', status: 1 },
                            children: [{
                                head: {
                                    id: '2026111708',
                                    group_id: '2026111707',
                                    name: '以薯换福',
                                    client_id: 191,
                                    status: 1,
                                    start_time: nowSec - 3600,
                                    end_time: nowSec + 86400,
                                },
                                maple_market: {
                                    activity_coin: 100,
                                    base_price: 200,
                                    daily_state: { seed_claimed: true, shared: true },
                                },
                            }],
                        }],
                    }).finish(),
                };
            }
            if (service === 'gamepb.activitypb.ActivityService' && method === 'Operate') {
                const req = types.MapleMarketOperateRequest.decode(body);
                const cmd = Number(req.cmd);
                if (cmd === 92) {
                    return {
                        body: types.MapleMarketOperateReply.encode({
                            id: req.id,
                            cmd: 92,
                            maple_market_get_shop: { shop: { base_price: 200, boost_value: 20, remain_quota: 500 }, can_sell: true },
                        }).finish(),
                    };
                }
                if (cmd === 93) {
                    soldCount = Number(req.maple_market_sell.sell_count);
                    return {
                        body: types.MapleMarketOperateReply.encode({
                            id: req.id,
                            cmd: 93,
                            maple_market_sell: { sold_count: soldCount, final_price: 220, activity_coin_income: soldCount * 220 },
                        }).finish(),
                    };
                }
                if (cmd === 97) {
                    return {
                        body: types.MapleMarketOperateReply.encode({
                            id: req.id,
                            cmd: 97,
                            maple_market_get_goods_list: { goods: [], activity_coin: 100 },
                        }).finish(),
                    };
                }
            }
            if (service === 'gamepb.travelpb.TravelService') {
                if (method === 'GetTravelInfo') {
                    return {
                        body: types.TravelGetTravelInfoReply.encode({
                            summary: {
                                travel_profile: { level: 1, exp: 0 },
                                travel_state: { phase: [{ dog_id: 90001, phase: 0 }] },
                                goods_list: [{ id: 501, item_id: 8010011, item_count: 1, price: 10, limit_count: 10, bought_num: 0, unlocked: true }],
                            },
                        }).finish(),
                    };
                }
                if (method === 'GetMap') return { body: types.TravelGetMapReply.encode({ cities: [] }).finish() };
                if (method === 'BuyGoods') {
                    foodBought = true;
                    return { body: types.TravelBuyGoodsReply.encode({ get_items: [{ id: 8010011, count: 1 }] }).finish() };
                }
                if (method === 'PlaceItem') {
                    dispatchedReq = types.TravelPlaceItemRequest.decode(body);
                    return { body: types.TravelPlaceItemReply.encode({}).finish() };
                }
            }
            if (service === 'gamepb.cardbookpb.CardBookService') {
                if (method === 'GetCardBook') {
                    const req = types.CardBookGetCardBookRequest.decode(body);
                    assert.equal(Number(req.category_id), 1, 'GetCardBook must send category_id=1');
                    return {
                        body: types.CardBookGetCardBookReply.encode({
                            cards: unlockedCardId ? [{ card_id: unlockedCardId, count: 1 }] : [],
                            books: [{ book_id: 1, claimed_reward_ids: [] }],
                        }).finish(),
                    };
                }
                if (method === 'GetDailyQuota') return { body: types.CardBookGetDailyQuotaReply.encode({ daily_gift_remaining: 3, daily_request_remaining: 1 }).finish() };
                if (method === 'GetCardInbox') return { body: types.CardBookGetCardInboxReply.encode({ messages: [] }).finish() };
                if (method === 'UnlockCardByFragment') {
                    const req = types.CardBookUnlockCardByFragmentRequest.decode(body);
                    unlockedCardId = Number(req.card_id);
                    fragmentCount = 2;
                    return { body: types.CardBookUnlockCardByFragmentReply.encode({ card: { card_id: unlockedCardId, count: 1 } }).finish() };
                }
            }
            if (service === 'gamepb.closefriendpb.CloseFriendService') {
                if (method === 'GetCloseFriends') return { body: types.CloseFriendGetCloseFriendsReply.encode({ is_open: true, close_friends: [] }).finish() };
                if (method === 'GetCloseFriendInteractions') return { body: types.CloseFriendGetCloseFriendInteractionsReply.encode({ reward_record: [], records: [] }).finish() };
                if (method === 'GetCloseFriendCandidates') return { body: types.CloseFriendGetCloseFriendCandidatesReply.encode({ candidates: [] }).finish() };
                if (method === 'GetCloseFriendApplications') {
                    return {
                        body: types.CloseFriendGetCloseFriendApplicationsReply.encode({
                            applications: [
                                { gid: 1001, name: '新密友', apply_type: 1, relation_type: 4 },
                                { gid: 2002, name: '申请解除者', apply_type: 2, relation_type: 4 },
                            ],
                        }).finish(),
                    };
                }
                if (method === 'AcceptCloseFriend') {
                    const req = types.CloseFriendAcceptCloseFriendRequest.decode(body);
                    acceptedGids.push(Number(req.gid));
                    return { body: types.CloseFriendAcceptCloseFriendReply.encode({}).finish() };
                }
            }
            throw new Error(`Unexpected RPC ${service}.${method}`);
        };

        delete require.cache[require.resolve('../dist/services/travel-activity')];
        delete require.cache[require.resolve('../dist/services/maple-market-activity')];
        delete require.cache[require.resolve('../dist/services/close-friend-activity')];
        const travelSvc = require('../dist/services/travel-activity');
        const mapleSvc = require('../dist/services/maple-market-activity');
        const cfSvc = require('../dist/services/close-friend-activity');

        await travelSvc.runTravelAutomation({
            autoRewards: true,
            autoDispatch: true,
            autoBuyFood: true,
            autoUnlockCard: true,
        });
        assert.equal(foodBought, true, 'should auto-buy food when stock is empty');
        assert.ok(dispatchedReq, 'should auto-dispatch idle dog');
        assert.equal(Number(dispatchedReq.dog_id), 90001);
        assert.equal(Number(dispatchedReq.foods[0].id), 8010011);
        assert.equal(Number(dispatchedReq.toys[0].id), 70110003);
        assert.equal(unlockedCardId, 1700002, 'should unlock lowest fragment cost card first');

        await mapleSvc.runMapleMarketAutomation({ force: true, autoRewards: false, autoSell: true });
        assert.equal(soldCount, 5, 'should only sell unlocked sweet potatoes (5), leaving locked (9) intact');

        await cfSvc.runCloseFriendAutomation({ autoRewards: false, autoAccept: true });
        assert.deepEqual(acceptedGids, [1001], 'should only auto-accept establish applications (type=1), never dissolve (type=2)');
    } finally {
        userState.gid = origGid;
        network.sendMsgAsync = origSend;
        warehouse.getBag = origBag;
    }
});

test('Travel automation discovers owned idle dogs from GetDogInfo and computes wakeup timestamp', async () => {
    await loadProto();
    const network = require('../dist/utils/network');
    const warehouse = require('../dist/services/warehouse');
    const origSend = network.sendMsgAsync;
    const origBag = warehouse.getBag;
    const nowSec = Math.floor(Date.now() / 1000);
    let dispatchedDogId = 0;

    warehouse.getBag = async () => ({
        item_bag: {
            items: [{ id: 8010011, count: 2 }],
        },
    });

    try {
        network.sendMsgAsync = async (service, method, body) => {
            if (service === 'gamepb.activitypb.ActivityService' && method === 'List') {
                return { body: types.GrowthFundListReply.encode({ groups: [] }).finish() };
            }
            if (service === 'gamepb.dogpb.DogService' && method === 'GetDogInfo') {
                return {
                    body: types.GetDogInfoReply.encode({
                        current_dog_id: 90003,
                        dogs: [
                            { id: 90001, field_7: 1 },
                            { id: 90003, field_7: 1 },
                        ],
                    }).finish(),
                };
            }
            if (service === 'gamepb.travelpb.TravelService') {
                if (method === 'GetTravelInfo') {
                    // 90001 处于疲劳期，而 90003 空闲但不在 travel_state 中
                    return {
                        body: types.TravelGetTravelInfoReply.encode({
                            summary: {
                                travel_profile: { level: 1, exp: 0 },
                                travel_state: {
                                    fatigue_until: [{ dog_id: 90001, fatigue_until: nowSec + 1800 }],
                                    phase: dispatchedDogId ? [{ dog_id: dispatchedDogId, phase: 2 }] : [],
                                    travel_end_s: dispatchedDogId ? nowSec + 1200 : 0,
                                },
                                items: [{ id: 8010011, count: dispatchedDogId ? 1 : 2 }],
                            },
                        }).finish(),
                    };
                }
                if (method === 'GetMap') return { body: types.TravelGetMapReply.encode({ cities: [] }).finish() };
                if (method === 'PlaceItem') {
                    const req = types.TravelPlaceItemRequest.decode(body);
                    dispatchedDogId = Number(req.dog_id);
                    return { body: types.TravelPlaceItemReply.encode({}).finish() };
                }
            }
            if (service === 'gamepb.cardbookpb.CardBookService') {
                if (method === 'GetCardBook') return { body: types.CardBookGetCardBookReply.encode({ cards: [], books: [] }).finish() };
                if (method === 'GetDailyQuota') return { body: types.CardBookGetDailyQuotaReply.encode({}).finish() };
                if (method === 'GetCardInbox') return { body: types.CardBookGetCardInboxReply.encode({}).finish() };
            }
            throw new Error(`Unexpected RPC ${service}.${method}`);
        };

        delete require.cache[require.resolve('../dist/services/travel-activity')];
        const travelSvc = require('../dist/services/travel-activity');
        const res = await travelSvc.runTravelAutomation({
            autoRewards: false,
            autoDispatch: true,
            autoBuyFood: false,
            autoUnlockCard: false,
        });
        assert.equal(dispatchedDogId, 90003, 'should discover and dispatch owned idle dog 90003 when 90001 is fatigued');
        assert.equal(res.nextWakeAtMs, (nowSec + 1200) * 1000 + 5000, 'should return travelEndAt + 5s wakeup timestamp');
    } finally {
        network.sendMsgAsync = origSend;
        warehouse.getBag = origBag;
    }
});
