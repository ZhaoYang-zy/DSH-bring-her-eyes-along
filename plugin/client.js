// DSH 里的配置面板：出现在 Settings → Plugins → Bring_Her_Eyes_Along 的插件页上。
// 数据全部来自插件自己的 8787 接口（同机 loopback，已开 CORS）。

window.__ModuleLoader__.load({
  id: 'dsh-bring-her-eyes-along',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const BASE = 'http://127.0.0.1:8787';

    /** 跟随宿主主题：读页面背景亮度，决定原生控件的明暗（否则下拉列表在深色主题下是白底白字）。 */
    function useDarkTheme() {
      const [dark, setDark] = React.useState(true);
      React.useEffect(() => {
        const read = () => {
          try {
            const bg = getComputedStyle(document.body).backgroundColor || '';
            const m = bg.match(/(\d+)\D+(\d+)\D+(\d+)/);
            if (!m) return;
            const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
            setDark(0.299 * r + 0.587 * g + 0.114 * b < 128);
          } catch {}
        };
        read();
        const observer = new MutationObserver(read);
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
        return () => observer.disconnect();
      }, []);
      return dark;
    }

    const styles = {
      wrap: { display: 'flex', flexDirection: 'column', gap: 14, font: 'inherit', color: 'inherit' },      row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
      muted: { opacity: 0.6, fontSize: 12 },
      dot: (up) => ({
        display: 'inline-block',
        width: 8,
        height: 8,
        borderRadius: '50%',
        marginRight: 7,
        background: up ? '#5fd3a2' : '#e5674f',
        boxShadow: up ? '0 0 6px rgba(95,211,162,.7)' : 'none',
      }),
      card: {
        border: '1px solid rgba(128,128,128,0.25)',
        borderRadius: 10,
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      },
      code: {
        fontFamily: 'ui-monospace, Consolas, monospace',
        fontSize: 26,
        letterSpacing: '0.28em',
        fontWeight: 600,
      },
      input: {
        font: 'inherit',
        color: 'inherit',
        background: 'rgba(128,128,128,0.12)',
        border: '1px solid rgba(128,128,128,0.3)',
        borderRadius: 8,
        padding: '6px 9px',
        width: '100%',
      },
      button: {
        font: 'inherit',
        color: 'inherit',
        background: 'rgba(128,128,128,0.16)',
        border: '1px solid rgba(128,128,128,0.35)',
        borderRadius: 8,
        padding: '6px 14px',
        cursor: 'pointer',
      },
      dot: (on) => ({
        width: 8,
        height: 8,
        borderRadius: '50%',
        display: 'inline-block',
        marginRight: 7,
        background: on ? '#3fb950' : '#d29922',
      }),
    };

    function Panel() {
      const dark = useDarkTheme();
      // 原生 select 的下拉列表由系统画，不跟随 CSS；必须显式给 option 上色 + color-scheme
      const field = {
        ...styles.input,
        colorScheme: dark ? 'dark' : 'light',
        background: dark ? '#0a0c11' : '#ffffff',
        color: dark ? '#e8eaf0' : '#111418',
      };
      const rootStyle = { ...styles.wrap, colorScheme: dark ? 'dark' : 'light' };
      const option = {
        background: dark ? '#0a0c11' : '#ffffff',
        color: dark ? '#e8eaf0' : '#111418',
      };
      const [summary, setSummary] = React.useState(null);
      const [error, setError] = React.useState(null);
      const [saved, setSaved] = React.useState('');
      const [voiceEnabled, setVoiceEnabled] = React.useState(true);
      const [videoEnabled, setVideoEnabled] = React.useState(true);
      const [frameIntervalMs, setFrameIntervalMs] = React.useState(1500);
      const [proactive, setProactive] = React.useState(true);
      const [proactiveIntervalSec, setProactiveIntervalSec] = React.useState('44');
      const proactiveEditedRef = React.useRef(false);
      const [ttsVoice, setTtsVoice] = React.useState('');
      const voiceEditedRef = React.useRef(false);
      const [agentMode, setAgentMode] = React.useState(false);
      const [gear, setGear] = React.useState('off');
      const [whitelist, setWhitelist] = React.useState('');
      const [toolChoices, setToolChoices] = React.useState(null);
      const [toolError, setToolError] = React.useState('');
      const [toolFilter, setToolFilter] = React.useState('');
      const agentEditedRef = React.useRef(false);
      const [fillerEnabled, setFillerEnabled] = React.useState(true);
      const [fillerText, setFillerText] = React.useState('我看一下啊。');
      const [agentSaved, setAgentSaved] = React.useState('');
      const [name, setName] = React.useState('');
      const [verbosity, setVerbosity] = React.useState('short');
      const [boundaries, setBoundaries] = React.useState('');
      const [dataDir, setDataDir] = React.useState('');
      const [dataDirSaved, setDataDirSaved] = React.useState('');
      const [voiceCfg, setVoiceCfg] = React.useState(null);
      const [voiceCheck, setVoiceCheck] = React.useState({});
      const [voiceRestart, setVoiceRestart] = React.useState(null);
      const [voiceSaved, setVoiceSaved] = React.useState('');
      const [services, setServices] = React.useState(null);
      const [serviceMsg, setServiceMsg] = React.useState('');
      const [serveInfo, setServeInfo] = React.useState(null);
      const [serveMsg, setServeMsg] = React.useState('');
      const [serveBusy, setServeBusy] = React.useState(false);
      const [calls, setCalls] = React.useState(null);
      const [callDetail, setCallDetail] = React.useState(null);
      const [callsMsg, setCallsMsg] = React.useState('');
      const [callsBusy, setCallsBusy] = React.useState(false);
      const [install, setInstall] = React.useState(null);
      const [installRoot, setInstallRoot] = React.useState('');
      const [installMsg, setInstallMsg] = React.useState('');
      const [fixedPairingCode, setFixedPairingCode] = React.useState('');
      const [pairingSaved, setPairingSaved] = React.useState('');
      const pairingEditedRef = React.useRef(false);
      const [newPersonaName, setNewPersonaName] = React.useState('');
      const [personaMsg, setPersonaMsg] = React.useState('');
      const [mergeFrom, setMergeFrom] = React.useState('');
      const [mergeTo, setMergeTo] = React.useState('');
      const [keepSourceMemory, setKeepSourceMemory] = React.useState(false);
      const [memoryMsg, setMemoryMsg] = React.useState('');
      const [notesCore, setNotesCore] = React.useState('');
      const [notesHistory, setNotesHistory] = React.useState('');
      const [notesSaved, setNotesSaved] = React.useState('');
      const notesEditedRef = React.useRef(false);

      const load = React.useCallback(async () => {
        try {
          const res = await fetch(`${BASE}/api/panel/summary`, { cache: 'no-store' });
          const data = await res.json();
          setSummary(data);
          setError(null);
          if (data.settings) {
            setVoiceEnabled(data.settings.voiceEnabled !== false);
            setVideoEnabled(data.settings.videoEnabled !== false);
            setFrameIntervalMs(Number(data.settings.frameIntervalMs ?? 1500));
            if (!pairingEditedRef.current) {
              setFixedPairingCode(data.settings.fixedPairingCode || '');
            }
            if (!proactiveEditedRef.current) {
              setProactive(data.settings.proactive !== false);
              const directSec = Number(data.settings.proactiveIntervalSec);
              const fallbackSec = Math.round(
                Math.max(3, 60 - 45 * Number(data.settings.initiative ?? 0.35)),
              );
              setProactiveIntervalSec(
                String(Number.isFinite(directSec) && directSec > 0 ? directSec : fallbackSec),
              );
            }
            // 音色也防止 5 秒轮询覆盖；如果保存的音色不属于当前后端，先显示第一个可用音色。
            if (!voiceEditedRef.current) {
              const voices = data.choices?.voices || [];
              const savedVoice = data.settings.ttsVoice || '';
              setTtsVoice(voices.length && !voices.some((item) => item.id === savedVoice)
                ? voices[0].id
                : savedVoice);
            }
            // 工具设置正在编辑时不要被 5 秒轮询覆盖；保存成功后 agentEditedRef 会复位
            if (!agentEditedRef.current) {
              setAgentMode(data.settings.agentMode === true);
              setGear(data.settings.gear || 'off');
              setWhitelist((data.settings.toolWhitelist || []).join('\n'));
              setFillerEnabled(data.settings.fillerEnabled !== false);
              setFillerText(data.settings.fillerText || '我看一下啊。');
            }
          }
          if (data.dataDir) setDataDir(data.dataDir.current || '');
          if (data.persona) {
            setName(data.persona.name || '');
            setVerbosity(data.persona.verbosity || 'short');
            setBoundaries((data.persona.boundaries || []).join('\n'));
          }
          if (data.notes && !notesEditedRef.current) {
            setNotesCore(data.notes.core ?? data.notes.text ?? '');
            setNotesHistory(data.notes.history ?? '');
          }
          if (Array.isArray(data.personas)) {
            const ids = new Set(data.personas.map((persona) => persona.id));
            setMergeFrom((prev) => (ids.has(prev)
              ? prev
              : (data.personas.find((persona) => !persona.active)?.id || '')));
            setMergeTo((prev) => (ids.has(prev)
              ? prev
              : (data.persona?.id || data.personas[0]?.id || '')));
          }

          const vc = await fetch(`${BASE}/api/voice-config`, { cache: 'no-store' }).then((r) => r.json());
          if (vc?.config) {
            setVoiceCfg((prev) => prev ?? vc.config);
            setVoiceCheck(vc.check || {});
            setVoiceRestart(vc.restart || null);
          }

          const svc = await fetch(`${BASE}/api/services/status`, { cache: 'no-store' }).then((r) => r.json());
          setServices(svc);

          const ins = await fetch(`${BASE}/api/install/status`, { cache: 'no-store' }).then((r) => r.json());
          setInstall(ins);
          setInstallRoot((prev) => prev || ins.root || '');
        } catch (err) {
          setError('连不上插件网关（127.0.0.1:8787）');
        }
      }, []);

      const loadTools = React.useCallback(async (refresh = false) => {
        setToolError('');
        try {
          const res = await fetch(`${BASE}/api/tools${refresh ? '?refresh=1' : ''}`, { cache: 'no-store' });
          const data = await res.json();
          if (data.ok && Array.isArray(data.tools)) {
            setToolChoices(data.tools);
          } else {
            setToolError(data.error || '读取工具列表失败');
          }
        } catch (err) {
          setToolError('读取工具列表失败，可手动填写');
        }
      }, []);

      React.useEffect(() => {
        loadTools(false);
      }, [loadTools]);

      const loadServe = React.useCallback(async () => {
        try {
          const data = await fetch(`${BASE}/api/serve`, { cache: 'no-store' }).then((res) => res.json());
          setServeInfo(data);
        } catch (err) {
          setServeInfo({ ok: false, installed: null, configured: false, status: '读取 Tailscale Serve 状态失败' });
        }
      }, []);

      React.useEffect(() => {
        loadServe();
      }, [loadServe]);

      const startServe = async () => {
        setServeBusy(true);
        setServeMsg('正在配置 Tailscale Serve…');
        try {
          const data = await fetch(`${BASE}/api/serve/start`, { method: 'POST' }).then((res) => res.json());
          if (data.ok) {
            setServeInfo((prev) => ({ ...(prev ?? {}), ok: true, configured: true, url: data.url, status: data.status, error: null, enableUrl: null }));
            setServeMsg('Serve 已启动，手机可以用上面的 HTTPS 地址配对');
          } else {
            setServeInfo((prev) => ({ ...(prev ?? {}), ...data, configured: false }));
            setServeMsg(data.error || '启动 Serve 失败');
          }
        } catch (err) {
          setServeMsg(`启动 Serve 请求失败：${err?.message ?? err}`);
        } finally {
          setServeBusy(false);
        }
      };

      const stopServe = async () => {
        if (typeof window !== 'undefined' && !window.confirm('停止会执行 tailscale serve reset，清空本机所有 Serve 配置。确定继续？')) return;
        setServeBusy(true);
        setServeMsg('正在停止 Tailscale Serve…');
        try {
          const data = await fetch(`${BASE}/api/serve/stop`, { method: 'POST' }).then((res) => res.json());
          if (data.ok) {
            setServeInfo((prev) => ({ ...(prev ?? {}), ok: true, configured: false, url: null, status: 'No serve config', enableUrl: null, error: null }));
            setServeMsg('Serve 已停止');
          } else {
            setServeMsg(data.error || '停止 Serve 失败');
          }
        } catch (err) {
          setServeMsg(`停止 Serve 请求失败：${err?.message ?? err}`);
        } finally {
          setServeBusy(false);
        }
      };

      const loadCalls = React.useCallback(async () => {
        setCallsBusy(true);
        try {
          const data = await fetch(`${BASE}/api/calls?limit=20`, { cache: 'no-store' }).then((res) => res.json());
          if (data.ok) {
            setCalls(data.episodes || []);
            setCallsMsg('');
          } else {
            setCallsMsg(data.error || '读取通话记录失败');
          }
        } catch (err) {
          setCallsMsg('读取通话记录失败');
        } finally {
          setCallsBusy(false);
        }
      }, []);

      const openCall = async (id) => {
        setCallsBusy(true);
        try {
          const data = await fetch(`${BASE}/api/calls?id=${encodeURIComponent(id)}`, { cache: 'no-store' }).then((res) => res.json());
          if (data.ok) {
            setCallDetail({ episode: data.episode, turns: data.turns || [] });
            setCallsMsg('');
          } else {
            setCallsMsg(data.error || '读取这通电话失败');
          }
        } catch (err) {
          setCallsMsg('读取这通电话失败');
        } finally {
          setCallsBusy(false);
        }
      };

      const fmtTime = (ms) => (ms ? new Date(Number(ms)).toLocaleString() : '-');

      React.useEffect(() => {
        loadCalls();
      }, [loadCalls]);

      React.useEffect(() => {
        if (callDetail) return undefined;
        const timer = setInterval(loadCalls, 10000);
        return () => clearInterval(timer);
      }, [callDetail, loadCalls]);

      React.useEffect(() => {
        load();
        const timer = setInterval(load, 5000);
        return () => clearInterval(timer);
      }, [load]);

      const flash = (text) => {
        setSaved(text);
        setTimeout(() => setSaved(''), 1800);
      };

      const saveSettings = async () => {
        const intervalSec = Number(proactiveIntervalSec);
        if (!Number.isFinite(intervalSec) || intervalSec < 3 || intervalSec > 3600) {
          flash('主动开口间隔请填 3–3600 秒');
          return;
        }
        const res = await fetch(`${BASE}/api/settings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            voiceEnabled,
            videoEnabled,
            frameIntervalMs,
            ttsVoice,
            proactive,
            proactiveIntervalSec: intervalSec,
          }),
        });
        const data = await res.json();
        if (data.ok) {
          voiceEditedRef.current = false;
          proactiveEditedRef.current = false;
          if (data.settings?.ttsVoice) setTtsVoice(data.settings.ttsVoice);
          if (data.settings?.proactiveIntervalSec != null) {
            setProactiveIntervalSec(String(data.settings.proactiveIntervalSec));
          }
          flash('设置已保存，手机那边立刻生效');
        } else {
          flash(data.error || '保存失败');
        }
      };

      const savePairingCode = async () => {
        const code = fixedPairingCode.trim();
        if (code && !/^\d{6}$/.test(code)) {
          setPairingSaved('固定配对码必须是 6 位数字，留空表示自动轮换');
          return;
        }
        const res = await fetch(`${BASE}/api/settings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ fixedPairingCode: code || null }),
        });
        const data = await res.json();
        if (data.ok) {
          pairingEditedRef.current = false;
          setFixedPairingCode(data.settings?.fixedPairingCode || '');
          setPairingSaved(code ? '已设置永久配对码' : '已恢复 10 分钟自动轮换');
          setTimeout(() => setPairingSaved(''), 3500);
        } else {
          setPairingSaved(data.error || '保存失败');
        }
      };

      const saveDataDir = async () => {
        const res = await fetch(`${BASE}/api/data-dir`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dataDir }),
        });
        const data = await res.json();
        if (data.ok) {
          setDataDirSaved('已保存，重启 DSH 后生效');
          setTimeout(() => setDataDirSaved(''), 4000);
        } else {
          setDataDirSaved(data.error || '保存失败');
        }
      };

      const startServices = async () => {
        setServiceMsg('正在启动…');
        const res = await fetch(`${BASE}/api/services/start`, { method: 'POST' });
        const data = await res.json();
        setServiceMsg(data.ok ? `已拉起（pid ${data.pid ?? '?'}），约 20 秒就绪` : data.error || '启动失败');
        setTimeout(() => setServiceMsg(''), 8000);
      };

      const stopServices = async () => {
        setServiceMsg('正在停止…');
        await fetch(`${BASE}/api/services/stop`, { method: 'POST' });
        setServiceMsg('已请求停止');
        setTimeout(() => setServiceMsg(''), 4000);
      };

      const restartServices = async () => {
        setServiceMsg('正在重启（先停后起，约 25 秒）…');
        const res = await fetch(`${BASE}/api/services/restart`, { method: 'POST' });
        const data = await res.json();
        setServiceMsg(data.ok ? `已重启（pid ${data.pid ?? '?'}），等状态变绿` : data.error || '重启失败');
      };

      const startInstall = async () => {
        if (!installRoot.trim()) {
          setInstallMsg('先填安装目录');
          return;
        }
        setInstallMsg('正在安装…首次要下载约 9 GB，可以放着不管');
        const res = await fetch(`${BASE}/api/install`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ root: installRoot.trim() }),
        });
        const data = await res.json();
        setInstallMsg(data.ok ? '安装已开始，进度见下方日志' : data.error || '启动失败');
      };

      const saveAgentSettings = async () => {
        const res = await fetch(`${BASE}/api/settings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            agentMode,
            gear,
            toolWhitelist: whitelist.split('\n').map((line) => line.trim()).filter(Boolean),
            fillerEnabled,
            fillerText,
          }),
        });
        const data = await res.json();
        if (data.ok) {
          agentEditedRef.current = false;
          const chosen = whitelist.split('\n').map((line) => line.trim()).filter(Boolean);
          const known = new Set((toolChoices ?? []).map((tool) => tool.name));
          const unknown = chosen.filter((name) => !known.has(name));
          setAgentSaved(unknown.length
            ? `已保存；但 ${unknown.length} 个名字不在可用列表里，下一通电话会退回普通回复`
            : '已保存，下一通电话生效');
          setTimeout(() => setAgentSaved(''), 6000);
        } else {
          setAgentSaved(data.error || '保存失败');
        }
      };

      const saveVoiceConfig = async () => {
        if (!voiceCfg) return;
        const res = await fetch(`${BASE}/api/voice-config`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(voiceCfg),
        });
        const data = await res.json();
        if (data.ok) {
          setVoiceCfg(data.config);
          setVoiceCheck(data.check || {});
          if (data.restart) setVoiceRestart(data.restart);
          setVoiceSaved('已保存');
          setTimeout(() => setVoiceSaved(''), 5000);
        } else {
          setVoiceSaved(data.error || '保存失败');
        }
      };

      const voiceField = (label, key) => {
        const state = voiceCheck?.[key];
        const mark = state ? (state.exists ? ' ✓' : ' ✗ 路径不存在') : '';
        return h('div', { key },
          h('div', { style: styles.muted }, label + mark),
          h('input', {
            style: field,
            value: voiceCfg?.[key] ?? '',
            onChange: (e) => setVoiceCfg({ ...voiceCfg, [key]: e.target.value }),
          }));
      };

      const savePersona = async () => {
        const res = await fetch(`${BASE}/api/panel/persona`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name,
            verbosity,
            boundaries: boundaries.split('\n').map((s) => s.trim()).filter(Boolean),
          }),
        });
        const data = await res.json();
        if (data.ok) flash('人设已保存，下一句生效');
        else flash(data.error || '保存失败');
        load();
      };

      const saveNotes = async () => {
        const res = await fetch(`${BASE}/api/panel/notes`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ core: notesCore, history: notesHistory }),
        });
        const data = await res.json();
        if (data.ok) {
          notesEditedRef.current = false;
          setNotesCore(data.notes?.core ?? notesCore);
          setNotesHistory(data.notes?.history ?? notesHistory);
          setNotesSaved('笔记已保存');
          setTimeout(() => setNotesSaved(''), 2500);
          await load();
        } else {
          setNotesSaved(data.error || '保存失败');
        }
      };

      const selectPersona = async (id) => {
        if (!id) return;
        setPersonaMsg('正在切换…');
        try {
          const res = await fetch(`${BASE}/api/panel/persona/select`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id }),
          });
          const data = await res.json();
          if (data.ok) {
            setPersonaMsg(`已切换到「${data.persona?.name || id}」`);
            setCallDetail(null);
            notesEditedRef.current = false;
            await load();
            loadCalls();
          } else {
            setPersonaMsg(data.error || '切换失败');
          }
        } catch {
          setPersonaMsg('切换失败');
        }
      };

      const createPersona = async () => {
        const personaName = newPersonaName.trim();
        if (!personaName) {
          setPersonaMsg('先填新人设名字');
          return;
        }
        setPersonaMsg('正在新建…');
        try {
          const res = await fetch(`${BASE}/api/panel/persona/create`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              name: personaName,
              verbosity,
              boundaries: boundaries.split('\n').map((line) => line.trim()).filter(Boolean),
            }),
          });
          const data = await res.json();
          if (data.ok) {
            setNewPersonaName('');
            setPersonaMsg(`已新建并切换到「${data.persona?.name || personaName}」`);
            setCallDetail(null);
            notesEditedRef.current = false;
            await load();
            loadCalls();
          } else {
            setPersonaMsg(data.error || '新建失败');
          }
        } catch {
          setPersonaMsg('新建失败');
        }
      };

      const mergeMemories = async () => {
        if (!mergeFrom || !mergeTo || mergeFrom === mergeTo) {
          setMemoryMsg('请选择两个不同的人设');
          return;
        }
        const personas = summary?.personas ?? [];
        const source = personas.find((persona) => persona.id === mergeFrom);
        const target = personas.find((persona) => persona.id === mergeTo);
        const modeText = keepSourceMemory ? '来源记忆会保留（只复制）。' : '合并后来源人设的笔记和通话记录会被清空。';
        if (!window.confirm(`把「${source?.name || mergeFrom}」的笔记和记忆合并到「${target?.name || mergeTo}」？${modeText}`)) {
          return;
        }
        setMemoryMsg('正在合并…');
        try {
          const res = await fetch(`${BASE}/api/panel/memory/merge`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ from: mergeFrom, to: mergeTo, keepSource: keepSourceMemory }),
          });
          const data = await res.json();
          if (data.ok) {
            const dup = data.skipped ? `，跳过 ${data.skipped} 条重复` : '';
            const notesPart = data.notes?.merged
              ? `、笔记已合并（核心 ${data.notes.chars} 字 / 历史 ${data.notes.historyChars} 字）`
              : '、来源没有笔记';
            setMemoryMsg(`已合并 ${data.episodes} 通通话${notesPart}${dup}`);
            await load();
            loadCalls();
          } else {
            setMemoryMsg(data.error || '合并失败');
          }
        } catch {
          setMemoryMsg('合并失败');
        }
      };

      if (error) {
        return h('div', { style: rootStyle }, h('div', { style: styles.muted }, error));
      }
      if (!summary) {
        return h('div', { style: rootStyle }, h('div', { style: styles.muted }, '读取中…'));
      }

      const voice = summary.voice || {};
      const personas = Array.isArray(summary.personas) && summary.personas.length
        ? summary.personas
        : (summary.persona
            ? [{ id: summary.persona.id, name: summary.persona.name, active: true, memory: summary.memory }]
            : []);

      const selectedTools = new Set(whitelist.split('\n').map((line) => line.trim()).filter(Boolean));
      const knownToolNames = new Set((toolChoices ?? []).map((tool) => tool.name));
      const unknownTools = [...selectedTools].filter((name) => !knownToolNames.has(name));
      const filterText = toolFilter.trim().toLowerCase();
      const visibleToolChoices = (toolChoices ?? []).filter((tool) =>
        !filterText ||
        tool.name.toLowerCase().includes(filterText) ||
        String(tool.description ?? '').toLowerCase().includes(filterText));
      const toolGroups = (() => {
        const order = ['联网', '浏览器', '文件', '命令', '协作', 'Office', '后台任务', '定时', '目标', '其它'];
        const map = new Map(order.map((group) => [group, []]));
        for (const tool of visibleToolChoices) {
          (map.get(tool.group) ?? map.get('其它')).push(tool);
        }
        return [...map.entries()].filter(([, items]) => items.length);
      })();
      const toggleTool = (name, on) => {
        const current = whitelist.split('\n').map((line) => line.trim()).filter(Boolean);
        const next = on ? [...new Set([...current, name])] : current.filter((item) => item !== name);
        setWhitelist(next.join('\n'));
        agentEditedRef.current = true;
      };
      const markAgentEdited = () => {
        agentEditedRef.current = true;
      };

      return h(
        'div',
        { style: rootStyle },

        // 状态
        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.row },
            h('span', null, h('i', { style: styles.dot(summary.gateway != null) }), '网关 ', h('b', null, `${summary.gateway.host}:${summary.gateway.port}`)),
            h('span', { style: styles.muted }, `运行 ${summary.gateway.uptimeSec}s`)),
          h('div', { style: styles.row },
            h('span', null, h('i', { style: styles.dot(summary.model?.brain) }), '大脑 ',
              h('b', null, summary.model?.brain ? `${summary.model.provider}/${summary.model.model}` : '未接上')),
            h('span', null, h('i', { style: styles.dot(voice.ready) }), '语音 ',
              h('b', null, voice.ready ? `ASR + ${voice.tts || 'TTS'}` : '未启动'))),
          h('div', { style: styles.row },
            h('span', { style: styles.muted },
              `核心笔记 ${summary.memory?.notes?.core?.lines ?? 0} 行 · 历史 ${summary.memory?.notes?.history?.lines ?? 0} 行 · 出门 ${summary.memory?.episodes ?? 0} 次`),
            h('span', { style: styles.muted }, `${summary.sessions} 个会话在线`)),
        ),

        // 服务
        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.row },
            h('span', null, '本地语音服务'),
            h('span', { style: styles.muted }, services?.script ? '脚本已找到' : '未找到启动脚本')),
          h('div', { style: styles.row },
            h('span', null,
              h('i', { style: styles.dot(services?.voice?.up) }),
              '主服务 8811 ',
              h('b', null, services?.voice?.up ? `${services.voice.asr ? 'ASR 就绪' : 'ASR 未就绪'} · ${services.voice.tts || '无 TTS'}` : '未启动')),
            h('span', null,
              h('i', { style: styles.dot(services?.cosy?.up && services?.cosy?.ready) }),
              'CosyVoice 8812 ',
              h('b', null, services?.cosy?.up ? (services.cosy.ready ? '就绪' : '加载中') : '未启动'))),
          h('div', { style: styles.row },
            h('button', { style: styles.button, onClick: restartServices, disabled: !services?.script }, '一键重启'),
            h('button', { style: styles.button, onClick: startServices, disabled: !services?.script }, '启动'),
            h('button', { style: styles.button, onClick: stopServices }, '停止'),
            h('span', { style: styles.muted }, serviceMsg || '改完配置点「一键重启」即可生效')),
          services?.script
            ? h('div', { style: styles.muted }, `脚本：${services.script}`)
            : h('div', { style: styles.muted }, '没找到 start-voice.ps1，请在语音目录手动启动'),
        ),

        // 手机远程访问（Tailscale Serve）
        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.row },
            h('span', null, '手机远程访问（Tailscale）'),
            h('span', { style: styles.muted },
              serveInfo?.configured ? 'Serve 已开启' : serveInfo?.installed === false ? '未安装 Tailscale' : 'Serve 未开启')),
          h('div', { style: styles.row },
            h('span', null,
              h('i', { style: styles.dot(serveInfo?.configured) }),
              serveInfo?.url ? ` ${serveInfo.url}` : ' 手机暂时访问不到 8787')),
          serveInfo?.status
            ? h('div', {
                style: { ...styles.muted, whiteSpace: 'pre-wrap', maxHeight: 90, overflow: 'auto', fontSize: 11 },
              }, serveInfo.status)
            : null,
          h('div', { style: styles.row },
            h('button', { style: styles.button, onClick: startServe, disabled: serveBusy || serveInfo?.installed === false },
              serveBusy ? '配置中…' : (serveInfo?.configured ? '重新配置' : '启动 Serve')),
            h('button', { style: styles.button, onClick: stopServe, disabled: serveBusy || !serveInfo?.configured }, '停止 Serve'),
            h('button', { style: styles.button, onClick: loadServe, disabled: serveBusy }, '刷新'),
            h('span', { style: styles.muted }, serveMsg || '只需启动一次；手机用这个 HTTPS 地址配对')),
          serveInfo?.enableUrl
            ? h('div', { style: { ...styles.muted, color: '#d29922' } },
                'Tailscale 还没启用 Serve/HTTPS，先打开：',
                h('a', {
                  href: serveInfo.enableUrl,
                  target: '_blank',
                  rel: 'noreferrer',
                  style: { color: '#58a6ff', wordBreak: 'break-all' },
                }, serveInfo.enableUrl))
            : null,
          h('div', { style: styles.muted },
            '手机和电脑登录同一个 Tailscale 账号；Serve 只在 tailnet 内可见，不是公网。'),
        ),

        // 通话记录（memory.db）
        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.row },
            h('span', null, '通话记录'),
            h('span', { style: styles.muted },
              callDetail ? `#${callDetail.episode.id}` : (calls ? `${calls.length} 通` : '读取中…'))),
          callDetail
            ? h('div', null,
                h('div', { style: styles.row },
                  h('button', { style: styles.button, onClick: () => setCallDetail(null) }, '返回列表'),
                  h('button', { style: styles.button, onClick: () => openCall(callDetail.episode.id), disabled: callsBusy }, '刷新')),
                h('div', { style: styles.muted },
                  `${fmtTime(callDetail.episode.startedAt)} → ${fmtTime(callDetail.episode.endedAt)}`),
                h('div', { style: styles.muted }, callDetail.episode.summary || '（未提炼）'),
                h('div', {
                  style: {
                    maxHeight: 240,
                    overflow: 'auto',
                    marginTop: 6,
                    border: '1px solid rgba(128,128,128,0.2)',
                    borderRadius: 6,
                    padding: 6,
                  },
                },
                  callDetail.turns.length === 0
                    ? h('div', { style: styles.muted }, '这通电话没有留下对话（可能连上后没说话）。')
                    : callDetail.turns.map((turn, index) =>
                        h('div', { key: index, style: { marginBottom: 4 } },
                          h('b', null, turn.role === 'me' ? '我：' : '她：'),
                          h('span', null, turn.text)))))
            : h('div', null,
                h('div', { style: styles.row },
                  h('button', { style: styles.button, onClick: loadCalls, disabled: callsBusy }, callsBusy ? '读取中…' : '刷新'),
                  h('span', { style: styles.muted }, callsMsg || '点一条看逐条对话')),
                h('div', { style: { maxHeight: 240, overflow: 'auto', marginTop: 6 } },
                  (calls ?? []).length === 0
                    ? h('div', { style: styles.muted }, callsBusy ? '读取中…' : '还没有通话记录')
                    : (calls ?? []).map((episode) =>
                        h('div', {
                          key: episode.id,
                          onClick: () => openCall(episode.id),
                          style: { cursor: 'pointer', padding: '4px 0', borderBottom: '1px solid rgba(128,128,128,0.12)' },
                        },
                          h('div', { style: styles.row },
                            h('span', null, `#${episode.id}`),
                            h('span', { style: styles.muted }, `${episode.turns} 轮 · ${fmtTime(episode.startedAt)}`)),
                          h('div', { style: styles.muted }, episode.summary || '（未提炼/未结束）'))))),
          h('div', { style: styles.muted }, '来自 memory.db 的文本记录；画面和工具调用在 vision.log / 完整会话里。'),
        ),

        // 语音环境安装
        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.row },
            h('span', null, '语音环境'),
            h('span', { style: styles.muted },
              install?.ready ? '已就绪' : install?.running ? '安装中…' : '未安装')),
          h('div', { style: styles.muted }, '安装目录（venv、模型、语音服务都放这里）'),
          h('input', { style: field, value: installRoot, onChange: (e) => setInstallRoot(e.target.value) }),
          h('div', { style: styles.row },
            h('button', { style: styles.button, onClick: startInstall, disabled: install?.running },
              install?.ready ? '重新安装' : '一键安装'),
            h('span', { style: styles.muted }, installMsg || '需要 Python 3.10–3.12；约 9 GB 磁盘')),
          install
            ? h('div', { style: { display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12 } },
                h('span', null, h('i', { style: styles.dot(install.state?.venvMain) }), '主环境'),
                h('span', null, h('i', { style: styles.dot(install.state?.venvTts) }), 'TTS 环境'),
                h('span', null, h('i', { style: styles.dot(install.state?.models) }), '模型'),
                h('span', null, h('i', { style: styles.dot(install.state?.config) }), '配置'))
            : null,
          install?.steps?.length
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 12 } },
                install.steps.map((step) =>
                  h('div', { key: step.name, style: { opacity: step.status === 'running' ? 1 : 0.75 } },
                    h('i', { style: styles.dot(step.status === 'ok') }),
                    step.name,
                    ' ',
                    h('span', { style: styles.muted }, step.detail || ''))))
            : null,
          install?.failed
            ? h('div', { style: { ...styles.muted, color: '#ff8f7a' } },
                `失败于 ${install.failed.name}：${install.failed.detail}`)
            : null,
          install?.lines?.length
            ? h('pre', {
                style: {
                  maxHeight: 180,
                  overflow: 'auto',
                  fontSize: 11,
                  lineHeight: 1.5,
                  background: dark ? '#0a0c11' : '#f5f6f8',
                  color: dark ? '#9aa3b2' : '#444',
                  border: '1px solid rgba(128,128,128,.2)',
                  borderRadius: 8,
                  padding: 10,
                  margin: 0,
                  whiteSpace: 'pre-wrap',
                },
              }, install.lines.join('\n'))
            : null,
        ),

        // 配对
        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.muted },
            summary.pairing?.permanent ? '固定配对码（永久有效，仅本机可见）' : '手机配对码（10 分钟有效，仅本机可见）'),
          h('div', { style: styles.code }, summary.pairing?.code || '——'),
          h('div', { style: styles.row },
            h('span', { style: styles.muted }, `手机打开 http://<电脑IP>:${summary.gateway.port}/`),
            h('button', {
              style: styles.button,
              onClick: () => navigator.clipboard?.writeText(`${summary.gateway.host}:${summary.gateway.port}`),
            }, '复制地址')),
          h('div', null,
            h('div', { style: styles.muted }, '固定配对码（6 位数字；留空 = 10 分钟自动轮换）'),
            h('input', {
              style: field,
              maxLength: 6,
              inputMode: 'numeric',
              placeholder: '例如 123456',
              value: fixedPairingCode,
              onChange: (e) => {
                setFixedPairingCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                pairingEditedRef.current = true;
              },
            })),
          h('div', { style: styles.row },
            h('button', { style: styles.button, onClick: savePairingCode }, '保存配对码'),
            pairingSaved ? h('span', { style: styles.muted }, pairingSaved) : null),
        ),

        // 声音与画面
        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.row },
            h('span', null, '声音'),
            h('label', null, h('input', {
              type: 'checkbox',
              checked: voiceEnabled,
              onChange: (e) => setVoiceEnabled(e.target.checked),
            }), ' 她说话')),
          h('div', { style: styles.row },
            h('span', null, '画面'),
            h('label', null, h('input', {
              type: 'checkbox',
              checked: videoEnabled,
              onChange: (e) => setVideoEnabled(e.target.checked),
            }), ' 开摄像头')),
          h('div', null,
            h('div', { style: styles.muted }, '取帧间隔（秒，0.5–30，可手填）'),
            h('input', {
              type: 'number',
              min: 0.5,
              max: 30,
              step: 0.5,
              style: field,
              value: String(frameIntervalMs / 1000),
              disabled: !videoEnabled,
              onChange: (e) => {
                const seconds = Number(e.target.value);
                if (Number.isFinite(seconds) && seconds > 0) {
                  // 先存在本地，保存时再钳一次
                  setFrameIntervalMs(Math.round(seconds * 1000));
                }
              },
            }),
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 } },
              (summary.choices?.frames || []).map((f) =>
                h('button', {
                  key: f.ms,
                  style: { ...styles.button, padding: '3px 9px', fontSize: 12, opacity: videoEnabled ? 1 : 0.5 },
                  disabled: !videoEnabled,
                  onClick: () => setFrameIntervalMs(f.ms),
                }, `${f.ms / 1000}s`)))),
          h('div', { style: styles.row },
            h('span', null, '主动'),
            h('label', null, h('input', {
              type: 'checkbox',
              checked: proactive,
              onChange: (e) => {
                setProactive(e.target.checked);
                proactiveEditedRef.current = true;
              },
            }), ' 看画面时自己开口')),
          h('div', null,
            h('div', { style: styles.muted }, '主动开口间隔（秒，3–3600，可手填）'),
            h('input', {
              type: 'number',
              min: 3,
              max: 3600,
              step: 1,
              style: field,
              value: proactiveIntervalSec,
              onChange: (e) => {
                setProactiveIntervalSec(e.target.value);
                proactiveEditedRef.current = true;
              },
            }),
            h('div', { style: styles.muted }, '每到一个间隔只看最新一帧；觉得画面里有新东西才会开口。')),
          h('div', null,
            h('div', { style: styles.muted }, '音色'),
            h('select', {
              style: field,
              value: ttsVoice,
              disabled: !voiceEnabled,
              onChange: (e) => { setTtsVoice(e.target.value); voiceEditedRef.current = true; },
            }, (summary.choices?.voices || []).map((v) =>
              h('option', { key: v.id, value: v.id, style: option }, v.label)))),
          h('div', { style: styles.row },
            h('button', { style: styles.button, onClick: saveSettings }, '保存声音与画面'),
            saved ? h('span', { style: styles.muted }, saved) : null),
        ),

        // 人设
        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.row }, h('span', null, '人设'), h('span', { style: styles.muted }, '每个人设的记忆独立；改完下一句生效')),
          h('div', null,
            h('div', { style: styles.muted }, '当前人设'),
            h('select', {
              style: field,
              value: summary.persona?.id || '',
              onChange: (e) => selectPersona(e.target.value),
            }, personas.map((persona) =>
              h('option', { key: persona.id, value: persona.id, style: option },
                `${persona.name}${persona.active ? '（当前）' : ''} · 核心 ${persona.memory?.notes?.core?.lines ?? 0} 行 / 历史 ${persona.memory?.notes?.history?.lines ?? 0} 行`)))),
          h('div', { style: styles.muted }, '切换后，下面的名字/边界、笔记和通话记录都会跟着切换。'),
          h('div', null,
            h('div', { style: styles.muted }, '新建人设'),
            h('input', {
              style: field,
              placeholder: '新人设名字',
              value: newPersonaName,
              onChange: (e) => setNewPersonaName(e.target.value),
            }),
            h('div', { style: styles.row },
              h('button', { style: styles.button, onClick: createPersona }, '新建并切换'),
              personaMsg ? h('span', { style: styles.muted }, personaMsg) : null)),
          h('div', null,
            h('div', { style: styles.muted }, '名字'),
            h('input', { style: field, value: name, onChange: (e) => setName(e.target.value) })),
          h('div', null,
            h('div', { style: styles.muted }, '说话长度'),
            h('select', {
              style: field,
              value: verbosity,
              onChange: (e) => setVerbosity(e.target.value),
            },
              h('option', { value: 'short', style: option }, '一句 / 两句（最快）'),
              h('option', { value: 'medium', style: option }, '两三句'),
              h('option', { value: 'long', style: option }, '愿意展开'))),
          h('div', { style: styles.muted }, '主动开口的开关和间隔在上方「声音与画面」卡片里设置。'),
          h('div', null,
            h('div', { style: styles.muted }, '边界（一行一条）'),
            h('textarea', {
              style: { ...field, minHeight: 64, resize: 'vertical' },
              value: boundaries,
              onChange: (e) => setBoundaries(e.target.value),
            })),
          h('div', { style: styles.row },
            h('button', { style: styles.button, onClick: savePersona }, '保存人设'),
            saved ? h('span', { style: styles.muted }, saved) : null),
        ),

        // 当前人设的记忆笔记
        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.row },
            h('span', null, '记忆笔记'),
            h('span', { style: styles.muted }, '当前人设自己的两层笔记')),
          h('div', { style: styles.muted }, '核心笔记（长期稳定的事实、偏好、关系、约定；每轮都会带上）'),
          h('textarea', {
            style: { ...field, minHeight: 150, resize: 'vertical', fontSize: 13, lineHeight: 1.6 },
            value: notesCore,
            onChange: (e) => {
              setNotesCore(e.target.value);
              notesEditedRef.current = true;
            },
          }),
          h('div', { style: styles.muted }, '历史记录（更早的事件和细节；聊天时按话题检索，历史里会带旧画面引用）'),
          h('textarea', {
            style: { ...field, minHeight: 220, resize: 'vertical', fontSize: 13, lineHeight: 1.6 },
            value: notesHistory,
            onChange: (e) => {
              setNotesHistory(e.target.value);
              notesEditedRef.current = true;
            },
          }),
          h('div', { style: styles.row },
            h('button', { style: styles.button, onClick: saveNotes }, '保存笔记'),
            notesSaved ? h('span', { style: styles.muted }, notesSaved) : null),
          h('div', { style: styles.muted },
            '每次通话结束后，她会更新核心笔记并追加一条历史记录（包含这次通话保存的画面引用）；你也可以手动修改。'),
        ),

        // 记忆合并
        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.row },
            h('span', null, '记忆合并'),
            h('span', { style: styles.muted }, '人设之间默认分开记，需要时再合并')),
          h('div', null,
            h('div', { style: styles.muted }, '来源人设'),
            h('select', {
              style: field,
              value: mergeFrom,
              onChange: (e) => setMergeFrom(e.target.value),
            }, personas.map((persona) =>
              h('option', { key: persona.id, value: persona.id, style: option },
                `${persona.name}${persona.active ? '（当前）' : ''} · 核心 ${persona.memory?.notes?.core?.lines ?? 0} 行 / 历史 ${persona.memory?.notes?.history?.lines ?? 0} 行 / ${persona.memory?.episodes ?? 0} 通`)))),
          h('div', null,
            h('div', { style: styles.muted }, '合并到'),
            h('select', {
              style: field,
              value: mergeTo,
              onChange: (e) => setMergeTo(e.target.value),
            }, personas.map((persona) =>
              h('option', { key: persona.id, value: persona.id, style: option },
                `${persona.name}${persona.active ? '（当前）' : ''} · 核心 ${persona.memory?.notes?.core?.lines ?? 0} 行 / 历史 ${persona.memory?.notes?.history?.lines ?? 0} 行 / ${persona.memory?.episodes ?? 0} 通`)))),
          h('label', null, h('input', {
            type: 'checkbox',
            checked: keepSourceMemory,
            onChange: (e) => setKeepSourceMemory(e.target.checked),
          }), ' 保留来源记忆（只复制，不清空）'),
          h('div', { style: styles.row },
            h('button', {
              style: styles.button,
              onClick: mergeMemories,
              disabled: personas.length < 2 || !mergeFrom || !mergeTo || mergeFrom === mergeTo,
            }, '合并记忆'),
            memoryMsg ? h('span', { style: styles.muted }, memoryMsg) : null),
          h('div', { style: styles.muted },
            '默认会把来源的通话记录、笔记和旧记忆移到目标，重复条目只保留一条；勾选上面的选项则只复制。'),
        ),

        // 数据目录
        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.row },
            h('span', null, '数据目录'),
            h('span', { style: styles.muted }, '记忆、人设、设置都存在这里')),
          h('div', { style: styles.muted }, `当前：${summary.dataDir?.current || '—'}`),
          h('input', { style: field, value: dataDir, onChange: (e) => setDataDir(e.target.value) }),
          h('div', { style: styles.row },
            h('button', { style: styles.button, onClick: saveDataDir }, '保存数据目录'),
            h('span', { style: styles.muted }, dataDirSaved || '改完要重启 DSH 才会搬过去')),
          h('div', { style: styles.muted },
            '填绝对路径，例如 D:\\her-eyes-data。换目录不会删除旧数据，方便回退。'),
        ),

        // 工具与推理
        h(
          'div',
          { style: styles.card },
          h('div', { style: styles.row },
            h('span', null, '工具与推理'),
            h('span', { style: styles.muted }, '让她能查东西之前先想清楚代价')),
          h('div', { style: styles.row },
            h('label', null, h('input', {
              type: 'checkbox',
              checked: agentMode,
              onChange: (e) => { setAgentMode(e.target.checked); markAgentEdited(); },
            }), ' 允许调用工具')),
          h('div', null,
            h('div', { style: styles.muted }, '档位（越高越愿意多查几步，也越慢）'),
            h('select', {
              style: field,
              value: gear,
              disabled: !agentMode,
              onChange: (e) => { setGear(e.target.value); markAgentEdited(); },
            }, (summary.choices?.gears || []).map((g) =>
              h('option', { key: g.id, value: g.id, style: option }, g.label)))),
          h('div', null,
            h('div', { style: styles.muted }, '工具白名单（勾选要放给她的工具；空 = 不启用工具模式，普通回复）'),
            toolChoices
              ? h('div', null,
                  h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 } },
                    h('input', {
                      style: { ...field, flex: 1 },
                      placeholder: '筛选工具名…',
                      value: toolFilter,
                      disabled: !agentMode,
                      onChange: (e) => setToolFilter(e.target.value),
                    }),
                    h('button', {
                      style: styles.button,
                      disabled: !agentMode,
                      onClick: () => loadTools(true),
                    }, '刷新列表')),
                  h('div', {
                    style: {
                      maxHeight: 260,
                      overflow: 'auto',
                      border: '1px solid rgba(128,128,128,0.25)',
                      borderRadius: 6,
                      padding: 4,
                      marginTop: 6,
                    },
                  },
                    toolGroups.length === 0
                      ? h('div', { style: styles.muted }, '没有匹配的工具')
                      : toolGroups.map(([group, items]) =>
                          h('div', { key: group },
                            h('div', {
                              style: {
                                ...styles.muted,
                                fontWeight: 600,
                                margin: '6px 4px 2px',
                                fontSize: 12,
                              },
                            }, group),
                            items.map((tool) =>
                              h('label', {
                                key: tool.name,
                                style: {
                                  display: 'flex',
                                  gap: 6,
                                  alignItems: 'flex-start',
                                  padding: '3px 4px',
                                  cursor: agentMode ? 'pointer' : 'default',
                                  opacity: agentMode ? 1 : 0.55,
                                },
                              },
                                h('input', {
                                  type: 'checkbox',
                                  checked: selectedTools.has(tool.name),
                                  disabled: !agentMode,
                                  onChange: (e) => toggleTool(tool.name, e.target.checked),
                                }),
                                h('div', { style: { minWidth: 0 } },
                                  h('div', { style: { fontFamily: 'ui-monospace, monospace', fontSize: 12 } },
                                    tool.name,
                                    tool.danger
                                      ? h('span', { style: { color: '#d29922', marginLeft: 6 } }, '高权限')
                                      : null),
                                  String(tool.description ?? '')
                                    ? h('div', {
                                        style: { ...styles.muted, fontSize: 11, lineHeight: 1.35 },
                                      }, tool.description)
                                    : null)))))),
                  unknownTools.length
                    ? h('div', { style: { color: '#d29922', fontSize: 12, marginTop: 6 } },
                        `已保存但当前列表里没有：${unknownTools.join('、')}。这些名字会让工具模式退回普通回复，建议取消勾选。`)
                    : null,
                  h('div', { style: { ...styles.muted, fontSize: 11, marginTop: 6 } },
                    '标「高权限」的会动本机文件、执行命令、派子 agent 或改 DSH；电话场景慎选。'))
              : h('div', null,
                  h('div', { style: { color: '#d29922', fontSize: 12 } }, toolError || '正在读取工具列表…'),
                  h('textarea', {
                    style: { ...field, minHeight: 70, resize: 'vertical' },
                    value: whitelist,
                    disabled: !agentMode,
                    placeholder: 'web_search',
                    onChange: (e) => { setWhitelist(e.target.value); markAgentEdited(); },
                  }),
                  h('button', {
                    style: styles.button,
                    disabled: !agentMode,
                    onClick: () => loadTools(true),
                  }, '重试读取'))),
          h('div', { style: styles.row },
            h('label', null, h('input', {
              type: 'checkbox',
              checked: fillerEnabled,
              onChange: (e) => { setFillerEnabled(e.target.checked); markAgentEdited(); },
            }), ' 查之前先垫一句（避免几秒沉默）')),
          h('input', {
            style: field,
            value: fillerText,
            disabled: !agentMode || !fillerEnabled,
            onChange: (e) => { setFillerText(e.target.value); markAgentEdited(); },
          }),
          h('div', { style: styles.row },
            h('button', { style: styles.button, onClick: saveAgentSettings }, '保存工具设置'),
            h('span', { style: styles.muted }, agentSaved || '档位只影响工具步数和推理深度')),
        ),

        // 语音模型路径
        voiceCfg
          ? h(
              'div',
              { style: styles.card },
              h('div', { style: styles.row },
                h('span', null, '语音模型'),
                h('span', { style: styles.muted }, '改完要重启语音服务')),
              voiceField('模型缓存目录（ModelScope 下载到这）', 'modelscopeCache'),
              voiceField('CosyVoice2 权重目录', 'cosyModel'),
              voiceField('CosyVoice 源码目录', 'cosyDir'),
              voiceField('Matcha-TTS 源码目录', 'matchaDir'),
              voiceField('参考音色（wav）', 'cosyRef'),
              h('div', null,
                h('div', { style: styles.muted }, 'ASR 跑在哪'),
                h('select', {
                  style: field,
                  value: voiceCfg.asrDevice,
                  onChange: (e) => setVoiceCfg({ ...voiceCfg, asrDevice: e.target.value }),
                },
                  h('option', { value: 'cpu', style: option }, 'CPU（默认，省显存）'),
                  h('option', { value: 'cuda', style: option }, 'GPU'),
                  h('option', { value: 'auto', style: option }, '自动'))),
              h('div', null,
                h('div', { style: styles.muted }, 'TTS 后端'),
                h('select', {
                  style: field,
                  value: voiceCfg.ttsBackend,
                  onChange: (e) => setVoiceCfg({ ...voiceCfg, ttsBackend: e.target.value }),
                },
                  h('option', { value: 'cosyvoice', style: option }, 'CosyVoice2（本地）'),
                  h('option', { value: 'edge', style: option }, 'edge-tts（云端兜底）'),
                  h('option', { value: 'sapi', style: option }, 'Windows SAPI'),
                  h('option', { value: 'none', style: option }, '不用 TTS'))),
              h('div', { style: styles.row },
                h('button', { style: styles.button, onClick: saveVoiceConfig }, '保存语音配置'),
                h('span', { style: styles.muted }, voiceSaved || '改路径后要重启语音服务')),
              h('div', null,
                h('div', { style: styles.muted },
                  voiceRestart?.script
                    ? '重启语音服务：点上方「一键重启」，或复制这行执行：'
                    : '没找到启动脚本，请手动重启语音服务'),
                h('input', {
                  style: field,
                  readOnly: true,
                  value: voiceRestart?.command || voiceRestart?.voiceDir || '—',
                  onFocus: (e) => e.target.select(),
                }),
                h('div', { style: styles.muted },
                  voiceRestart?.script
                    ? `脚本位置：${voiceRestart.script}`
                    : `语音目录：${voiceRestart?.voiceDir || '未知'}`)),
            )
          : null,

        h('div', { style: styles.muted },
          '提示：网关地址、端口、模型在 cordis 配置里改，改完要重启 DSH。'),
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // 入口一：设置 → 插件 → Bring_Her_Eyes_Along（插件详情页里的配置区）
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register({
            name: 'plugins.bundle.config',
            key: 'dsh-bring-her-eyes-along',
          }, Panel));

        // 入口二：左下角 设置 → Bring_Her_Eyes_Along（和费用插件同一种形式）
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register({
            name: 'settings.section',
            id: 'her-eyes',
            order: 40,
            label: () => 'Bring_Her_Eyes_Along',
          }, Panel));
      },
    };
  },
});
