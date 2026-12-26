import { useEffect, useRef, useState } from 'react'
import { Send, Trash2 } from 'lucide-react'
import { ACTIVE_STAGES, TERMINAL_STAGES } from '../../data/applications'
import { getAppStatus, stageOf } from '../../lib/applications'
import { VOTES, castVote, clearVote, deleteComment, postComment, useAppComments, useAppVotes } from '../../lib/command'
import { Alert, Button, Chip, ChipGroup, Label, Textarea } from '../../components'

/* The pieces of an open application, shared by /admin and the Command Room so both read the same:
 * the form on the left, High Command's votes and discussion on the right (AppCase lays them out). */

const pad2 = n => String(n).padStart(2, '0')
const when = ts => {
  const d = ts?.toDate ? ts.toDate() : null
  return d ? d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Sending…'
}

// `side` is the discussion; without one (management outside High Command) the form takes the full width.
export function AppCase({ side, children }) {
  if (!side) return <div className="app-detail">{children}</div>
  return (
    <div className="case">
      <div className="app-detail">{children}</div>
      <aside className="case__side" aria-label="High Command discussion"><div className="case__stick">{side}</div></aside>
    </div>
  )
}

// The applicant's pitch first, since that is what gets argued about, then the facts.
export function AppAnswers({ app, rosterCheck }) {
  const facts = [
    ['Department',      app.department],
    ['Rank / Callsign', app.rank],
    ['Availability',    app.availability],
    ['Discord',         app.discord],
  ]
  return (
    <>
      <div>
        <div className="t-label">Why do you want to join SAPR?</div>
        <blockquote className="case__pitch">{app.why || '—'}</blockquote>
      </div>
      <dl className="case__facts">
        {facts.map(([k, v]) => <div key={k}><dt className="t-label">{k}</dt><dd>{v || '—'}</dd></div>)}
      </dl>
      {/* Checked live against that department's tab of the shared roster sheet (lib/deptRosters). */}
      <div className="app-detail__row">
        <div className="t-label">Roster check</div>
        {rosterCheck === undefined ? 'Checking rosters…'
          : rosterCheck ? <span className="app-detail__check"><Label tone={rosterCheck.tag.tone}>{rosterCheck.tag.label}</Label>{rosterCheck.detail}</span>
          : 'No roster for this department'}
      </div>
    </>
  )
}

// Moves the application through the pipeline. Without onStatus it only shows where it stands.
export function StageControl({ app, onStatus }) {
  const [err, setErr] = useState('')
  const statusId = getAppStatus(app)
  const pick = async id => {
    setErr('')
    try { await onStatus(app, id) }
    catch (x) { setErr(x.message || 'Could not change the stage.') }
  }
  return (
    <div className="app-detail__row">
      <div className="t-label">Stage</div>
      {onStatus ? (
        <div className="stack" style={{ gap: 8 }}>
          <ChipGroup>{ACTIVE_STAGES.map((s, i) => <Chip key={s.id} num={pad2(i + 1)} active={s.id === statusId} onClick={() => pick(s.id)}>{s.label}</Chip>)}</ChipGroup>
          <ChipGroup>{TERMINAL_STAGES.map(s => <Chip key={s.id} active={s.id === statusId} onClick={() => pick(s.id)}>{s.label}</Chip>)}</ChipGroup>
          {app.linkedUid && <span className="t-small">Ranger gives the linked account ranger access. Rejected blocks it.</span>}
          {err && <Alert>{err}</Alert>}
        </div>
      ) : (
        <span className="app-detail__check"><Label tone={stageOf(statusId).tone}>{stageOf(statusId).label}</Label><span className="t-small">The Game Warden makes the final call.</span></span>
      )}
    </div>
  )
}

/* A message list with a composer: the Command Chat, and each application's comments.
 * Enter sends, Shift+Enter breaks the line. Authors can delete their own messages. */
export function Thread({ items, me, onSend, onDelete, empty, placeholder }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [err,  setErr]  = useState('')
  const list = useRef(null)
  // Follow the newest message by scrolling the list itself, never the page or the dialog around it.
  useEffect(() => { if (list.current) list.current.scrollTop = list.current.scrollHeight }, [items?.length])

  const fail = x => setErr(x.code === 'permission-denied' ? 'Not allowed. Only High Command can do this.' : (x.message || 'Something went wrong.'))
  const send = async e => {
    e.preventDefault()
    if (!text.trim() || busy) return
    setBusy(true); setErr('')
    try { await onSend(text); setText('') } catch (x) { fail(x) } finally { setBusy(false) }
  }
  const remove = async id => {
    if (!window.confirm('Delete this message?')) return
    setErr('')
    try { await onDelete(id) } catch (x) { fail(x) }
  }

  return (
    <div className="thread">
      <div className="thread__list" ref={list} role="log" tabIndex={0} aria-label="Messages">
        {items === null ? <p className="thread__empty">Loading…</p>
          : items.length === 0 ? <p className="thread__empty">{empty}</p>
          : items.map(m => (
            <div key={m.id} className={'thread__msg' + (m.email === me ? ' is-mine' : '')}>
              <div className="thread__meta">
                <b>{m.name}</b>{m.rank && <span>{m.rank}</span>}<time>{when(m.createdAt)}</time>
                {m.email === me && <button type="button" className="thread__del" aria-label="Delete message" title="Delete" onClick={() => remove(m.id)}><Trash2 size={14}/></button>}
              </div>
              <p>{m.text}</p>
            </div>
          ))}
      </div>
      <form className="thread__form" onSubmit={send}>
        <Textarea rows={2} value={text} placeholder={placeholder} aria-label={placeholder} maxLength={2000}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) send(e) }}/>
        <Button type="submit" size="sm" icon={Send} disabled={busy || !text.trim()}>{busy ? 'Sending…' : 'Send'}</Button>
      </form>
      {err && <Alert>{err}</Alert>}
    </div>
  )
}

// Each vote button carries its count and the names behind it, so where everyone stands reads at a glance.
export function Discussion({ app, author }) {
  const votes    = useAppVotes(app.id)
  const comments = useAppComments(app.id)
  const mine     = votes?.find(v => v.email === author.email)?.vote
  const [err, setErr] = useState('')

  const vote = async v => {
    setErr('')
    try { await (mine === v ? clearVote(app.id, author.email) : castVote(app.id, author, v)) }
    catch (x) { setErr(x.code === 'permission-denied' ? 'Not allowed. Only High Command can vote.' : (x.message || 'Vote failed.')) }
  }

  return (
    <>
      <div>
        <div className="case__h"><h4>Your vote</h4><span>{mine ? 'Tap again to clear' : 'Not cast yet'}</span></div>
        <div className="votes">
          {VOTES.map(v => {
            const who = (votes || []).filter(x => x.vote === v.value)
            return (
              <div key={v.value} className="votes__col">
                <button type="button" aria-pressed={mine === v.value} className={'votes__btn votes__btn--' + v.tone + (mine === v.value ? ' is-on' : '')} onClick={() => vote(v.value)}>
                  {v.label}<b>{who.length}</b>
                </button>
                {who.map(x => <small key={x.id}>{x.email === author.email ? 'You' : x.name}</small>)}
              </div>
            )
          })}
        </div>
        {err && <Alert>{err}</Alert>}
      </div>
      <div className="case__talk">
        <div className="case__h"><h4>Discussion</h4><span>High Command only</span></div>
        <Thread items={comments} me={author.email} empty="No comments yet. Say what you make of this one."
          placeholder="Your take on this applicant…"
          onSend={t => postComment(app.id, author, t)} onDelete={id => deleteComment(app.id, id)}/>
      </div>
    </>
  )
}
