export const approvalLabels = { PENDING: '待审批', APPROVED: '已通过', REJECTED: '已驳回' }

const formatter = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'short',
  timeStyle: 'medium',
  timeZone: 'Asia/Shanghai',
  hour12: false,
})

export const approvalTime = (date: string) => formatter.format(new Date(date))
