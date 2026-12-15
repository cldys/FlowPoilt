import { useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import {
  ArrowRight,
  Mail,
  LockKeyhole,
  Eye,
  EyeOff,
  UserRoundPlus,
  Ticket,
  Clock3,
  GitFork,
  MessageSquareText,
  Gift,
  MousePointer2,
} from 'lucide-react'
import { login, ApiError, queryClient } from './api'
import { Brand } from './brand'
import { ServiceStatus } from './health'

export function Preview() {
  const [paid, setPaid] = useState(false)
  return (
    <section className="preview" aria-label="新用户转化示例">
      <div className="previewHead">
        <span>流程示例</span>
        <b>新用户转化</b>
      </div>
      <div className="canvas">
        <div className="block">
          <i className="green">
            <UserRoundPlus />
          </i>
          <div>
            用户注册<small>触发营销流程</small>
          </div>
        </div>
        <div className="stem" />
        <div className="block">
          <i className="orange">
            <Ticket />
          </i>
          <div>
            发放新人券<small>20 元优惠券</small>
          </div>
        </div>
        <div className="stem long">
          <span>
            <Clock3 size={14} />
            等待 3 天
          </span>
        </div>
        <div className="block condition">
          <i className="violet">
            <GitFork />
          </i>
          <div>
            是否已下单？<small>查询订单并判断</small>
          </div>
          <MousePointer2 className="pointer" size={26} fill="#6552f3" color="white" />
        </div>
        <div className="fork">
          <span className={paid ? 'on' : ''}>是</span>
          <span className={!paid ? 'on' : ''}>否</span>
        </div>
        <div className="branches">
          <button aria-pressed={paid} onClick={() => setPaid(true)} className="block">
            <i className="green">
              <Gift />
            </i>
            <div>
              赠送积分<small>100 积分</small>
            </div>
          </button>
          <button aria-pressed={!paid} onClick={() => setPaid(false)} className="block">
            <i className="violet">
              <MessageSquareText />
            </i>
            <div>
              发送提醒<small>AI 生成短信</small>
            </div>
          </button>
        </div>
      </div>
      <div className="toggle" role="group" aria-label="订单状态">
        <button type="button" aria-pressed={!paid} onClick={() => setPaid(false)}>
          未下单
        </button>
        <button type="button" aria-pressed={paid} onClick={() => setPaid(true)}>
          已下单
        </button>
      </div>
      <p aria-live="polite">
        {paid ? '已下单用户会获得 100 积分。' : '未下单用户会收到一条优惠券提醒。'}
      </p>
    </section>
  )
}

export function Login() {
  const [show, setShow] = useState(false)
  const auth = useMutation({
    mutationFn: login,
    onSuccess: (user) => {
      if (location.hash === '#/login') location.hash = ''
      else if (location.hash === '#/login/copy') location.hash = '/scenarios/import'
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'profile' })
      queryClient.setQueryData(['profile'], user)
    },
  })
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    auth.mutate({ email: String(data.get('email')), password: String(data.get('password')) })
  }
  const error =
    auth.error instanceof ApiError
      ? auth.error.status === 401
        ? '邮箱或密码错误，请重试'
        : auth.error.message
      : '连接失败，请检查服务后重试'
  return (
    <main className="login">
      <section className="signin">
        <header>
          <Brand />
          <button type="button" onClick={() => (location.hash = '/scenarios')}>
            测试场景中心
          </button>
          <ServiceStatus />
        </header>
        <form onSubmit={submit}>
          <h1>登录工作台</h1>
          <p>编排营销流程，验证每一次触达。</p>
          <label htmlFor="email">邮箱地址</label>
          <div className="field">
            <Mail size={18} />
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="username"
              required
              placeholder="name@example.com"
              maxLength={254}
            />
          </div>
          <label htmlFor="password">登录密码</label>
          <div className="field">
            <LockKeyhole size={18} />
            <input
              id="password"
              name="password"
              type={show ? 'text' : 'password'}
              autoComplete="current-password"
              required
              placeholder="请输入密码"
              maxLength={256}
            />
            <button
              type="button"
              aria-label={show ? '隐藏密码' : '显示密码'}
              onClick={() => setShow(!show)}
            >
              {show ? <EyeOff size={19} /> : <Eye size={19} />}
            </button>
          </div>
          {auth.isError && <div role="alert">{error}</div>}
          <button className="primary enter" disabled={auth.isPending}>
            {auth.isPending ? '正在登录…' : '登录'}
            <ArrowRight size={18} />
          </button>
          {import.meta.env.DEV && (
            <details>
              <summary>本地演示账号</summary>
              <p>
                运营账号 <code>operator-a@flowpilot.test</code>
                <br />
                在项目终端运行 <code>pnpm demo:password</code> 查看本机初始密码。
              </p>
            </details>
          )}
        </form>
        <footer>
          FlowPilot <span>/</span> 智能营销流程平台
        </footer>
      </section>
      <Preview />
    </main>
  )
}
