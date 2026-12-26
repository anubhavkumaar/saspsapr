import { useEffect, useMemo, useRef, useState } from 'react'
import { signInWithEmailAndPassword } from 'firebase/auth'
import { collection, collectionGroup, onSnapshot, orderBy, query } from 'firebase/firestore'
import { Inbox, MessagesSquare, Send, Trash2 } from 'lucide-react'
import { auth, db } from '../firebase'
import { useAuthWithRole } from '../lib/auth'
import { getAppStatus } from '../lib/applications'
import { checkApplicant, useDeptRosters } from '../lib/deptRosters'
import {
  HIGH_COMMAND_RANKS, VOTES, authorOf, castVote, clearVote, deleteChat, deleteComment, postChat, postComment,
  useAppComments, useAppVotes, useCommandChat, useHighCommand,
} from '../lib/command'
import { STATUS_PIPELINE } from '../data/applications'
import {
  Alert, ApplicationCard, Button, Empty, Label, LoginCard, Modal, Reveal, SearchInput, Section, SectionHeader, Segmented, Textarea,
} from '../components'
import { RejectionNotice } from '../shell/RejectionNotice.jsx'

const stageOf = id => STATUS_PIPELINE.find(s => s.id === id) || STATUS_PIPELINE[0]
const TABS = [
  { value: 'applications', label: 'Applications', icon: Inbox },
  { value: 'chat',         label: 'Command Chat', icon: MessagesSquare },
]
const when = ts => {
  const d = ts?.toDate ? ts.toDate() : null
  if (!d) return 'sending…'
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

/* A message list with a composer — used for the Command Chat and for each application's comments.
 * Enter sends, Shift+Enter breaks the line. Authors can delete their own messages. */
function Thread({ items, me, onSend, onDelete, empty, placeholder }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [err,  setErr]  = useState('')
  const end = useRef(null)
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }) }, [items?.length])

  const send = async e => {
    e?.preventDefault()
    if (!text.trim() || busy) return
    setBusy(true); setErr('')
    try { await onSend(text); setText('') }
    catch (x) { setErr(x.code === 'permission-denied' ? 'Not allowed — only High Command can post here.' : (x.message || 'Could not send.')) }
    finally { setBusy(false) }
  }

  return (
    <div className="thread">
      <div className="thread__list">
        {items === null ? <p className="thread__empty">Loading…</p>
          : items.length === 0 ? <p className="thread__empty">{empty}</p>
          : items.map(m => (
            <div key={m.id} className={'thread__msg' + (m.email === me ? ' is-mine' : '')}>
              <div className="thread__meta">
                <b>{m.name}</b>{m.rank && <span>{m.rank}{m.badge ? ` · ${m.badge}` : ''}</span>}<time>{when(m.createdAt)}</time>
                {m.email === me && (
                  <button type="button" className="thread__del" aria-label="Delete message" title="Delete" onClick={() => onDelete(m.id)}><Trash2 size={13}/></button>
                )}
              </div>
              <p>{m.text}</p>
            </div>
          ))}
        <div ref={end}/>
      </div>
      <form className="thread__form" onSubmit={send}>
        <Textarea rows={2} value={text} placeholder={placeholder} maxLength={2000}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) send(e) }}/>
        <Button type="submit" icon={Send} disabled={busy || !text.trim()}>{busy ? 'Sending…' : 'Send'}</Button>
      </form>
      {err && <Alert>{err}</Alert>}
    </div>
  )
}

// One application: the answers, the roster check, where each member stands, and the discussion.
function AppDiscussion({ app, user, author, rosterCheck }) {
  const votes    = useAppVotes(app.id)
  const comments = useAppComments(app.id)
  const mine     = votes?.find(v => v.email === user.email)?.vote
  const [voteErr, setVoteErr] = useState('')

  const vote = async v => {
    setVoteErr('')
    try { await (mine === v ? clearVote(app.id, user.email) : castVote(app.id, author, v)) }
    catch (x) { setVoteErr(x.message || 'Vote failed.') }
  }

  const rows = [
    { q: 'Current Department', a: app.department },
    { q: 'Roster Check', a: rosterCheck === undefined ? 'Checking rosters…'
        : rosterCheck ? <span className="app-detail__check"><Label tone={rosterCheck.tag.tone}>{rosterCheck.tag.label}</Label>{rosterCheck.detail}</span>
        : 'No roster for this department' },
    { q: 'Current Rank / Callsign', a: app.rank || '—' },
    { q: 'Availability', a: app.availability || '—' },
    { q: 'Discord Tag', a: app.discord || '—' },
    { q: 'Why do you want to join SAPR?', a: app.why },
  ]

  return (
    <div className="app-detail">
      <div className="app-detail__row">
        <div className="t-label">Stage</div>
        <div><Label tone={stageOf(getAppStatus(app)).tone}>{stageOf(getAppStatus(app)).label}</Label></div>
      </div>
      {rows.map(({ q, a }) => <div key={q} className="app-detail__row"><div className="t-label">{q}</div><div>{a}</div></div>)}

      <div className="app-detail__row">
        <div className="t-label">Your call</div>
        <div className="votes">
          {VOTES.map(v => (
            <button key={v.value} type="button" className={'votes__btn votes__btn--' + v.tone + (mine === v.value ? ' is-on' : '')} onClick={() => vote(v.value)}>
              {v.label}
            </button>
          ))}
        </div>
        {votes && votes.length > 0 && (
          <ul className="votes__who">
            {votes.map(v => <li key={v.id}><Label tone={VOTES.find(x => x.value === v.vote)?.tone}>{v.vote}</Label>{v.name}{v.rank ? ` · ${v.rank}` : ''}</li>)}
          </ul>
        )}
        {voteErr && <Alert>{voteErr}</Alert>}
      </div>

      <div className="app-detail__row">
        <div className="t-label">Discussion</div>
        <Thread items={comments} me={user.email} empty="No comments yet. Start the discussion."
          placeholder="Your take on this applicant…"
          onSend={t => postComment(app.id, author, t)} onDelete={id => deleteComment(app.id, id)}/>
      </div>
    </div>
  )
}

// Vote and comment counts for every application, from two collection-group listeners rather than one per card.
function useTallies(enabled) {
  const [votes,    setVotes]    = useState({})
  const [comments, setComments] = useState({})
  useEffect(() => {
    if (!enabled) return
    const by = set => snap => {
      const m = {}
      snap.docs.forEach(d => { const id = d.ref.parent.parent?.id; if (id) (m[id] = m[id] || []).push(d.data()) })
      set(m)
    }
    const u1 = onSnapshot(collectionGroup(db, 'votes'),    by(setVotes),    () => setVotes({}))
    const u2 = onSnapshot(collectionGroup(db, 'comments'), by(setComments), () => setComments({}))
    return () => { u1(); u2() }
  }, [enabled])
  return { votes, comments }
}

function ApplicationsRoom({ user, author }) {
  const [apps,     setApps]     = useState(null)
  const [search,   setSearch]   = useState('')
  const [filter,   setFilter]   = useState('open')
  const [openId,   setOpenId]   = useState(null)
  const deptRosters = useDeptRosters()
  const tallies = useTallies(true)

  useEffect(() => onSnapshot(query(collection(db, 'sapr_applications'), orderBy('submittedAt', 'desc')),
    snap => setApps(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
    () => setApps([])), [])

  const shown = useMemo(() => {
    if (!apps) return []
    const q = search.trim().toLowerCase()
    return apps
      .filter(a => {
        const s = getAppStatus(a)
        if (filter === 'open')    return s !== 'ranger' && s !== 'rejected'
        if (filter === 'decided') return s === 'ranger' || s === 'rejected'
        return true
      })
      .filter(a => !q || [a.name, a.citizenId, a.department, a.rank, a.discord, a.why].some(v => v?.toLowerCase().includes(q)))
  }, [apps, search, filter])

  const tally = id => {
    const vs = tallies.votes[id] || []
    const tags = VOTES.map(v => ({ v, n: vs.filter(x => x.vote === v.value).length })).filter(t => t.n)
      .map(t => ({ label: `${t.n} ${t.v.label}`, tone: t.v.tone }))
    const c = (tallies.comments[id] || []).length
    return c ? [...tags, { label: `${c} comment${c === 1 ? '' : 's'}`, tone: 'info' }] : tags
  }
  const open = apps?.find(a => a.id === openId)

  if (apps === null) return <Empty>Loading applications…</Empty>
  return (
    <>
      <div className="admin-tools">
        <div className="admin-tools__row"><SearchInput placeholder="Search applications…" value={search} onChange={e => setSearch(e.target.value)}/></div>
        <div className="filters">
          {[['open', 'In progress'], ['decided', 'Decided'], ['all', 'All']].map(([v, l]) => (
            <button key={v} type="button" className={filter === v ? 'is-on' : ''} onClick={() => setFilter(v)}>{l}</button>
          ))}
        </div>
      </div>
      {shown.length === 0 ? <Empty>No applications here.</Empty> : (
        <div className="app-list">
          {shown.map((a, i) => {
            const st = stageOf(getAppStatus(a))
            const rc = filter === 'decided' ? null : checkApplicant(a, deptRosters)
            return (
              <Reveal key={a.id} delay={Math.min(i * 0.04, 0.3)}>
                <ApplicationCard name={a.name} citizenId={a.citizenId} department={a.department} rank={a.rank}
                  tags={[{ label: st.label, tone: st.tone }, ...(rc ? [rc.tag] : []), ...tally(a.id)]}
                  muted={st.id === 'ranger' || st.id === 'rejected'} why={a.why} availability={a.availability} discord={a.discord}
                  onClick={() => setOpenId(a.id)}/>
              </Reveal>
            )
          })}
        </div>
      )}
      {open && (
        <Modal open onClose={() => setOpenId(null)} width={680} title={open.name}
          sub={`CID: ${open.citizenId} · ${open.department}${open.rank ? ` · ${open.rank}` : ''}`}>
          <AppDiscussion key={open.id} app={open} user={user} author={author}
            rosterCheck={deptRosters.loading ? undefined : checkApplicant(open, deptRosters)}/>
        </Modal>
      )}
    </>
  )
}

function ChatRoom({ user, author }) {
  const messages = useCommandChat(true)
  return (
    <div className="command-chat">
      <Thread items={messages} me={user.email} empty="Nothing here yet. Say who you're looking at, what you've seen, what to do next."
        placeholder="Message High Command…" onSend={t => postChat(author, t)} onDelete={deleteChat}/>
    </div>
  )
}

// /command — the Game Warden, Asst. Game Warden and Lead Rangers: every application, a vote and a thread on each,
// and one channel for the three of them. Who gets in is decided by roster rank (see lib/command.js).
export default function Command() {
  const { user, authLoaded, justBlocked, clearBlocked } = useAuthWithRole()
  const hc = useHighCommand(user)
  const [tab, setTab] = useState(() => (window.location.hash === '#chat' ? 'chat' : 'applications'))
  const [loginErr,  setLoginErr]  = useState('')
  const [loginBusy, setLoginBusy] = useState(false)

  const pickTab = v => { setTab(v); try { window.history.replaceState(null, '', '#' + v) } catch { /* history unavailable */ } }
  const handleLogin = async ({ email, password }) => {
    setLoginErr(''); setLoginBusy(true)
    try { await signInWithEmailAndPassword(auth, email, password) }
    catch { setLoginErr('Invalid email or password.') }
    finally { setLoginBusy(false) }
  }

  if (!authLoaded || hc.loading) return <Section><Empty>Loading…</Empty></Section>
  if (!user) return (
    <Section>
      <div style={{ padding: '40px 0' }}>
        {justBlocked ? <RejectionNotice onDismiss={clearBlocked}/>
          : <LoginCard eyebrow="High Command Only" title="Command Room" error={loginErr} busy={loginBusy} onSubmit={handleLogin}/>}
      </div>
    </Section>
  )
  if (!hc.allowed) return (
    <Section>
      <div style={{ padding: '40px 0' }}>
        <div className="login" role="alertdialog" aria-labelledby="hc-denied">
          <div className="login__head"><h2 id="hc-denied" className="sh__title" style={{ fontSize: 44 }}>High Command Only</h2></div>
          <div className="login__body form-stack">
            <p>The Command Room is for the {HIGH_COMMAND_RANKS.join(', ').replace(/, ([^,]*)$/, ' and $1')}s.
              {hc.member ? ` Your account is linked to ${hc.member.badge} (${hc.member.rank}).` : ' Your account is not linked to a roster badge.'}</p>
          </div>
        </div>
      </div>
    </Section>
  )

  const author = authorOf(user, hc.member)
  return (
    <Section id="command">
      <Reveal><SectionHeader num="HQ" eyebrow="High Command Only" eyebrowTone="gold" title="Command Room"
        sub={`Signed in as ${author.name} · ${author.rank}. Every application, and the room to decide on them.`}/></Reveal>
      <Segmented options={TABS} value={tab} onChange={pickTab} style={{ marginBottom: 28 }}/>
      {tab === 'applications' ? <ApplicationsRoom user={user} author={author}/> : <ChatRoom user={user} author={author}/>}
    </Section>
  )
}
