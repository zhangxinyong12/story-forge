import { useState } from 'react';
import type { AuthState } from '../shared/types';

/** 登录门：未授权时整窗只显示此页。notice = 上次会话失效原因（启动恢复带回来的）。 */
export default function LoginGate({ notice, onAuthed }: {
  notice: string;
  onAuthed: (s: AuthState) => void;
}) {
  const [cdk, setCdk] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    if (!cdk.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const s = await window.reelbook.login(cdk.trim());
      onAuthed(s);
    } catch (e) {
      setError((e as Error).message || '授权失败');
    } finally {
      setBusy(false);
    }
  };

  const banner = notice && notice !== '尚未授权' ? notice : '';

  return (
    <div className="grid h-full w-full place-items-center bg-nav">
      <div className="card w-[380px] flex flex-col gap-4 p-8">
        <div className="text-center">
          <div className="text-2xl font-bold text-ink">映卷</div>
          <small className="text-[11px] tracking-[0.3em] text-dim">REELBOOK</small>
        </div>
        {banner && (
          <p className="rounded-lg bg-panel px-3.5 py-2.5 text-[13px] leading-relaxed text-err">{banner}</p>
        )}
        <label className="flex flex-col gap-1.5 text-[13px] font-semibold">
          授权卡密
          <input
            className="field font-mono"
            placeholder="输入卡密激活"
            autoFocus
            value={cdk}
            disabled={busy}
            onChange={e => setCdk(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void submit(); }}
          />
        </label>
        {error && <p className="text-xs leading-relaxed text-err">{error}</p>}
        <button className="btn btn-primary" disabled={busy || !cdk.trim()} onClick={() => void submit()}>
          {busy ? '验证中…' : '激活并进入'}
        </button>
        <p className="hint text-center">卡密绑定设备；换机或到期请联系您的服务商。</p>
      </div>
    </div>
  );
}
