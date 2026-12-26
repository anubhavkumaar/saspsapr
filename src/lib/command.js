import { useEffect, useState } from 'react'
import { addDoc, collection, deleteDoc, doc, limitToLast, onSnapshot, orderBy, query, serverTimestamp, setDoc } from 'firebase/firestore'
import { db } from '../firebase'
import { userDocId } from './auth'

/* High Command — the Game Warden, the Asst. Game Warden and the Lead Rangers.
 *
 * Membership comes from the roster, not from a role: an account's `badge` (set by management, not editable by its
 * owner) names its roster doc (sapr_roster/<badge lower-cased>), and that doc's rank decides. Promote someone on the
 * roster and they are in; move them down and they are out. firestore.rules makes the same check (isHighCommand). */
export const HIGH_COMMAND_RANKS = ['Game Warden', 'Asst. Game Warden', 'Lead Ranger']

// { loading, allowed, member } for the signed-in account. member is the roster doc it is linked to.
export function useHighCommand(user) {
  const [badge,  setBadge]  = useState(undefined)      // undefined = loading
  const [member, setMember] = useState(undefined)
  useEffect(() => {
    if (!user) return
    return onSnapshot(doc(db, 'sapr_users', userDocId(user.email)),
      snap => setBadge(snap.exists() ? (snap.data().badge || '') : ''),
      () => setBadge(''))
  }, [user])
  useEffect(() => {
    if (!badge) return
    return onSnapshot(doc(db, 'sapr_roster', badge.toLowerCase()),
      snap => setMember(snap.exists() ? { id: snap.id, ...snap.data() } : null),
      () => setMember(null))
  }, [badge])
  if (!user)               return { loading: false, allowed: false, member: null }
  if (badge === undefined) return { loading: true,  allowed: false, member: null }
  if (!badge)              return { loading: false, allowed: false, member: null }
  if (member === undefined) return { loading: true, allowed: false, member: null }
  return { loading: false, allowed: !!member && HIGH_COMMAND_RANKS.includes(member.rank), member }
}

// Who is writing: stored on every message, comment and vote, so the thread reads right even after a promotion.
export const authorOf = (user, member) => ({
  email: user.email,
  name:  (member?.name || user.email.split('@')[0]).trim(),
  rank:  member?.rank || '',
  badge: member?.badge || '',
})

const live = (q, set) => onSnapshot(q,
  snap => set(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
  () => set([]))

/* ── the department-wide channel ── */
export const CHAT_LIMIT = 200
export function useCommandChat(enabled) {
  const [messages, setMessages] = useState(null)
  useEffect(() => {
    if (!enabled) return
    return live(query(collection(db, 'sapr_command_chat'), orderBy('createdAt', 'asc'), limitToLast(CHAT_LIMIT)), setMessages)
  }, [enabled])
  return messages
}
export const postChat = (author, text) =>
  addDoc(collection(db, 'sapr_command_chat'), { ...author, text: text.trim(), createdAt: serverTimestamp() })
export const deleteChat = id => deleteDoc(doc(db, 'sapr_command_chat', id))

/* ── per-application comments and votes ── */
export function useAppComments(appId) {
  const [comments, setComments] = useState(null)
  useEffect(() => {
    if (!appId) return
    return live(query(collection(db, 'sapr_applications', appId, 'comments'), orderBy('createdAt', 'asc')), setComments)
  }, [appId])
  return comments
}
export const postComment = (appId, author, text) =>
  addDoc(collection(db, 'sapr_applications', appId, 'comments'), { ...author, text: text.trim(), createdAt: serverTimestamp() })
export const deleteComment = (appId, id) => deleteDoc(doc(db, 'sapr_applications', appId, 'comments', id))

// One vote per member per application, keyed by their account id, so changing it overwrites rather than adds.
export const VOTES = [
  { value: 'select', label: 'Select', tone: 'active' },
  { value: 'hold',   label: 'Hold',   tone: 'warn' },
  { value: 'reject', label: 'Reject', tone: 'danger' },
]
export function useAppVotes(appId) {
  const [votes, setVotes] = useState(null)
  useEffect(() => {
    if (!appId) return
    return live(collection(db, 'sapr_applications', appId, 'votes'), setVotes)
  }, [appId])
  return votes
}
export const castVote = (appId, author, vote) =>
  setDoc(doc(db, 'sapr_applications', appId, 'votes', userDocId(author.email)), { ...author, vote, updatedAt: serverTimestamp() })
export const clearVote = (appId, email) => deleteDoc(doc(db, 'sapr_applications', appId, 'votes', userDocId(email)))
