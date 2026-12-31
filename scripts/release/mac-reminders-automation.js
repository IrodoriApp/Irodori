// macOS JavaScript for Automation. Query only this task, never enumerate
// or print personal reminders. Preserve unrelated or ambiguous matches.
/* global Application */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- osascript invokes run(argv).
function run(argv) {
  const plan = JSON.parse(argv[0])
  const app = Application('com.apple.reminders')
  const title = 'Refresh the Irodori desktop update feed'
  const find = () => app.reminders.whose({ name: title })()
  const matches = find()
  const stamp = 'Irodori desktop-v1 · revision ' + plan.revision + ' · ' + plan.digest
  const body = stamp + '\nSign and publish the next revision before ' + plan.expires
  const date = new Date(plan.alarm)
  if (matches.length > 1 || !(date.getTime() > Date.now())) throw Error('Check reminders.')
  const task = matches[0]
  if (task) {
    const previous =
      /^Irodori desktop-v1 · revision ([1-9]\d*) · [a-f0-9]{64}\nSign and publish the next revision before [0-9T:.Z-]+$/.exec(
        task.body(),
      )
    if (!previous || Number(previous[1]) > plan.revision) throw Error('Conflicting reminder.')
    if (Number(previous[1]) === plan.revision && task.body() !== body)
      throw Error('Changed revision.')
    task.completed = false
    task.dueDate = date
    task.remindMeDate = date
    task.body = body
  } else {
    const item = app.Reminder({ name: title, body: body, dueDate: date, remindMeDate: date })
    app.defaultList().reminders.push(item)
  }
  const saved = find()
  if (
    saved.length !== 1 ||
    saved[0].body() !== body ||
    saved[0].completed() ||
    saved[0].dueDate().getTime() !== plan.alarm ||
    saved[0].remindMeDate().getTime() !== plan.alarm
  )
    throw Error('Reminder not confirmed.')
  return 'scheduled'
}
