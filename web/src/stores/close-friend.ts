import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'

export interface CloseFriendRewardItem {
  id: number
  count: number
  name: string
  image: string
}

export interface CloseFriendDto {
  gid: string
  relationType: number
  relationName: string
  name: string
  avatar: string
  remark: string
  level: number
  intimacy: number
  nextLevelNeed: number
  weekIntimacyRemain: number
  rewardClaimable: boolean
  playerLevel: number
  socialStats: {
    closeFriendDays: number
    totalSteal: number
    totalHelp: number
    totalPutSocial: number
  }
  privilege: {
    disableHelpPlant: boolean
    disableHelpHarvest: boolean
  }
}

export interface CloseFriendRewardRecordDto {
  gid: string
  name: string
  avatar: string
  relationType: number
  relationName: string
  oldLevel: number
  newLevel: number
  recordTime: number
}

export interface CloseFriendApplicationDto {
  gid: string
  name: string
  avatar: string
  applyType: number
  relationType: number
  relationName: string
  appliedAt: number
  playerLevel: number
}

export interface CloseFriendCandidateDto {
  gid: string
  name: string
  avatar: string
  intimacy: number
  applied: boolean
  playerLevel: number
}

export interface CloseFriendStateDto {
  isOpen: boolean
  hasReward: boolean
  relations: Array<{ relationType: number, name: string, maxCount: number, minIntimacy: number }>
  levels: Array<{ level: number, name: string, intimacyNeed: number, unlockDesc: string }>
  friends: CloseFriendDto[]
  rewardRecords: CloseFriendRewardRecordDto[]
  applications: CloseFriendApplicationDto[]
  candidates: CloseFriendCandidateDto[]
  interactRecords: Array<{ gid: string, name: string, avatar: string, time: number, interactType: number, count: number, coinValue: number }>
}

export type CloseFriendAction = 'claimReward' | 'acceptApplication' | 'rejectApplication' | 'apply' | 'setPrivilege'

/** 密友系统状态仓库。 */
export const useCloseFriendStore = defineStore('closeFriend', () => {
  const account = useAccountStore()
  const toast = useToastStore()
  const state = ref<CloseFriendStateDto | null>(null)
  const busy = ref(false)
  const error = ref('')
  let sequence = 0

  watch(() => account.currentAccountId, () => {
    sequence++
    state.value = null
    busy.value = false
    error.value = ''
  }, { flush: 'sync' })

  async function load() {
    const id = String(account.currentAccountId || '')
    if (!id || busy.value)
      return false
    const version = ++sequence
    busy.value = true
    error.value = ''
    try {
      const response = await api.get('/api/activities/close-friend', {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      if (version !== sequence)
        return false
      if (!response.data?.ok)
        throw new Error(response.data?.error || '读取密友系统失败')
      state.value = response.data.data as CloseFriendStateDto
      return true
    }
    catch (cause: any) {
      if (version === sequence)
        error.value = cause?.message || '读取密友系统失败，请刷新重试'
      return false
    }
    finally {
      if (version === sequence)
        busy.value = false
    }
  }

  async function operate(action: CloseFriendAction, input: Record<string, unknown> = {}) {
    const id = String(account.currentAccountId || '')
    if (!id || busy.value)
      return false
    const version = ++sequence
    busy.value = true
    error.value = ''
    try {
      const response = await api.post(`/api/activities/close-friend/${action}`, input, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      if (version !== sequence)
        return false
      if (!response.data?.ok)
        throw new Error(response.data?.error || '密友操作失败')
      const result = response.data.data || {}
      if (result.state)
        state.value = result.state as CloseFriendStateDto
      const rewardText = (result.rewards || [])
        .map((r: CloseFriendRewardItem) => `${r.name} ×${r.count}`)
        .join('、')
      toast.success(rewardText || result.message || '操作已完成')
      return true
    }
    catch (cause: any) {
      if (version === sequence)
        error.value = cause?.message || '密友操作失败，请刷新重试'
      return false
    }
    finally {
      if (version === sequence)
        busy.value = false
    }
  }

  return { state, busy, error, load, operate }
})
