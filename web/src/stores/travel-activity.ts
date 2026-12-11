import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'

export interface TravelItemDto {
  id: number
  count: number
  name: string
  image: string
  rarity: number
  desc: string
  isNew?: boolean
}

export interface TravelBattlePassTierDto {
  tierId: number
  needScore: number
  state: number
  reached: boolean
  freeClaimed: boolean
  paidClaimed: boolean
  canClaim: boolean
  freeRewards: TravelItemDto[]
  paidRewards: TravelItemDto[]
}

export interface TravelBattlePassDto {
  groupId: string
  activityId: string
  title: string
  startTime: number
  endTime: number
  status: number
  active: boolean
  unlocked: boolean
  level: number
  score: number
  nextNeedScore: number
  maxLevel: number
  expPerDiamond: number
  scoreItem: TravelItemDto
  claimableCount: number
  canClaimAll: boolean
  rules: string[]
  tiers: TravelBattlePassTierDto[]
}

export interface TravelDogDto {
  dogId: number
  name: string
  phase: number
  phaseText: string
  fatigueUntil: number
  fatigued: boolean
  speed: number
  skills: Array<{ skillId: number, name: string, desc: string, skillType: string }>
}

export interface TravelFoodDto extends TravelItemDto {
  placeMax: number
  requiredLevel: number
  travelMinutes: number
  tag: string
}

export interface TravelToyDto extends TravelItemDto {
  toyType: string
  effectDesc: string
}

export interface TravelGoodDto {
  goodsId: number
  item: TravelItemDto
  price: number
  limitCount: number
  boughtNum: number
  remaining: number | null
  unlocked: boolean
  soldOut: boolean
}

export interface TravelCityDto {
  cityId: number
  name: string
  desc: string
  isHidden: boolean
  visited: boolean
  visitCount: number
  visitedAt: number
  activatedCount: number
  totalCards: number
}

export interface TravelLetterDto {
  uid: string
  letterCfgId: number
  content: string
  createdAt: number
  dogId: number
  rewards: TravelItemDto[]
}

export interface TravelSettleDto {
  cityIds: number[]
  cityNames: string[]
  hiddenCityIds: number[]
  hiddenCityNames: string[]
  eventIds: number[]
  partnerGid: string
  rewards: TravelItemDto[]
}

export interface TravelDiaryDto {
  tripId: string
  arrivedAt: number
  date: string
  weather: string
  cityName: string
  hiddenCityName: string
  dogName: string
  companionName: string
  content: string
  rewards: TravelItemDto[]
}

export interface TravelStateDto {
  unlocked: boolean
  profile: { level: number, exp: number, nextLevelExp: number }
  tripId?: string
  prepareStartAt?: number
  prepareEndAt?: number
  travelStartAt?: number
  travelEndAt?: number
  luggage?: { food: TravelItemDto | null, toy: TravelItemDto | null }
  partner?: { gid: string, name: string, avatar: string, role: number } | null
  dogs: TravelDogDto[]
  foods: TravelFoodDto[]
  toys: TravelToyDto[]
  goods: TravelGoodDto[]
  cities: TravelCityDto[]
  letters: TravelLetterDto[]
  initialItem: { pending: boolean, items: TravelItemDto[] }
  pendingSettle: TravelSettleDto | null
  canClaimSettle: boolean
  canStartTravel: boolean
}

export interface CardBookRewardDto {
  id: number
  bookId: number
  requiredCount: number
  rewards: TravelItemDto[]
  reached: boolean
  claimed: boolean
  canClaim: boolean
}

export interface CardDto {
  id: number
  bookId: number
  name: string
  desc: string
  starLevel: number
  unlockFragmentCost: number
  canExchange: boolean
  owned: boolean
  count: number
  isNew: boolean
  canUnlockByFragment: boolean
}

export interface CardInboxDto {
  messageId: string
  type: number
  fromGid: string
  senderName: string
  cardId: number
  cardName: string
  createdAt: number
}

export interface CardBookStateDto {
  unlocked: boolean
  bookId: number
  bookName: string
  ownedCount: number
  totalCount: number
  fragment: TravelItemDto
  dailyGiftRemaining: number
  dailyRequestRemaining: number
  claimableRewardCount: number
  pendingGiftCount: number
  progressRewards: CardBookRewardDto[]
  cards: CardDto[]
  inbox: CardInboxDto[]
}

export interface TravelActivitySnapshot {
  serverTime: number
  title: string
  icon: string
  items: {
    coin: TravelItemDto
    fragment: TravelItemDto
    exp: TravelItemDto
  }
  battlePass: TravelBattlePassDto | null
  travel: TravelStateDto
  cardBook: CardBookStateDto
  diaries: TravelDiaryDto[] | null
}

export type TravelAction
  = | 'claimPass'
    | 'buyPassExp'
    | 'claimInitialItem'
    | 'claimSettle'
    | 'claimLetter'
    | 'placeItem'
    | 'buyGoods'
    | 'getDiaries'
    | 'claimBookReward'
    | 'unlockCard'
    | 'claimCardGift'
    | 'agreeCardRequest'
    | 'rejectCardRequest'

/** 川蜀纪行（战令 + 宠物游历 + 明信片图册）状态仓库。 */
export const useTravelActivityStore = defineStore('travelActivity', () => {
  const account = useAccountStore()
  const toast = useToastStore()
  const state = ref<TravelActivitySnapshot | null>(null)
  const diaries = ref<TravelDiaryDto[]>([])
  const diariesLoaded = ref(false)
  const busy = ref(false)
  const error = ref('')
  let sequence = 0

  watch(() => account.currentAccountId, () => {
    sequence++
    state.value = null
    diaries.value = []
    diariesLoaded.value = false
    busy.value = false
    error.value = ''
  }, { flush: 'sync' })

  async function load(options: { includeDiaries?: boolean } = {}) {
    const id = String(account.currentAccountId || '')
    if (!id || busy.value)
      return false
    const version = ++sequence
    busy.value = true
    error.value = ''
    try {
      const params: Record<string, string> = {}
      if (options.includeDiaries)
        params.includeDiaries = 'true'
      const response = await api.get('/api/activities/travel', {
        params,
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      if (version !== sequence)
        return false
      if (!response.data?.ok)
        throw new Error(response.data?.error || '读取川蜀纪行数据失败')
      const data = response.data.data as TravelActivitySnapshot
      state.value = data
      if (Array.isArray(data.diaries)) {
        diaries.value = data.diaries
        diariesLoaded.value = true
      }
      return true
    }
    catch (cause: any) {
      if (version === sequence)
        error.value = cause?.message || '读取川蜀纪行数据失败，请刷新重试'
      return false
    }
    finally {
      if (version === sequence)
        busy.value = false
    }
  }

  async function operate(action: TravelAction, input: Record<string, unknown> = {}) {
    const id = String(account.currentAccountId || '')
    if (!id || busy.value)
      return false
    const version = ++sequence
    busy.value = true
    error.value = ''
    try {
      const response = await api.post(`/api/activities/travel/${action}`, input, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      if (version !== sequence)
        return false
      if (!response.data?.ok)
        throw new Error(response.data?.error || '操作失败')
      const result = response.data.data || {}
      if (result.activity) {
        state.value = result.activity as TravelActivitySnapshot
        if (Array.isArray(result.activity.diaries)) {
          diaries.value = result.activity.diaries
          diariesLoaded.value = true
        }
      }
      if (action === 'getDiaries') {
        diaries.value = Array.isArray(result.diaries) ? result.diaries : []
        diariesLoaded.value = true
        return true
      }
      const rewardText = (result.rewards || [])
        .map((r: TravelItemDto) => `${r.name} ×${r.count}`)
        .slice(0, 5)
        .join('、')
      toast.success(rewardText || result.message || '操作已完成')
      return true
    }
    catch (cause: any) {
      if (version === sequence)
        error.value = cause?.message || '操作失败，请刷新重试'
      return false
    }
    finally {
      if (version === sequence)
        busy.value = false
    }
  }

  return { state, diaries, diariesLoaded, busy, error, load, operate }
})
