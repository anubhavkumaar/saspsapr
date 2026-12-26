import { doc, serverTimestamp, setDoc } from 'firebase/firestore'
import { db } from '../firebase'
import { STATUS_PIPELINE, STATUS_PRIORITY } from '../data/applications'

export const stageOf = id => STATUS_PIPELINE.find(s => s.id === id) || STATUS_PIPELINE[0]

// An application's stage: its `status`, else the highest-priority known tag, else pending (older documents only had tags).
export function getAppStatus(app) {
  const ids = STATUS_PIPELINE.map(s => s.id)
  if (app.status && ids.includes(app.status)) return app.status
  if (app.tags?.length) {
    const matched = app.tags.filter(t => ids.includes(t))
    if (matched.length)
      return matched.sort((a, b) => STATUS_PRIORITY.indexOf(a) - STATUS_PRIORITY.indexOf(b))[0]
  }
  return 'pending'
}

// Decided applications: accepted or turned down. Everything else is still in progress.
export const isDecided = app => ['ranger', 'rejected'].includes(getAppStatus(app))

// Move an application to a stage (management only, enforced by the rules). A linked account follows the decision:
// Ranger promotes it, Rejected blocks it; the stages in between, and unlinked applications, leave roles alone.
export async function setApplicationStage(app, statusId, email) {
  await setDoc(doc(db, 'sapr_applications', app.id), {
    status: statusId,
    tags: [statusId],
    statusUpdatedAt: serverTimestamp(),
    statusUpdatedBy: email,
  }, { merge: true })
  const role = { ranger: 'ranger', rejected: 'blocked' }[statusId]
  if (!app.linkedUid || !role) return
  await setDoc(doc(db, 'sapr_users', app.linkedUid), {
    role,
    roleUpdatedAt: serverTimestamp(),
    roleUpdatedBy: email,
    roleReason: `auto-synced from pipeline: ${statusId}`,
  }, { merge: true })
}
