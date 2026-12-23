export function send(token, kind, items, update, finish, attempt = 0) {
  const port = chrome.runtime.connect({ name: 'interline' })
  let ended = false
  function end(error, issues, attempt, limit) {
    if (ended) return
    ended = true
    port.disconnect()
    finish(error, issues, attempt, limit)
  }
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError
    end('后台连接中断，请重新启动。')
  })
  port.onMessage.addListener((msg) => {
    if (ended) return
    if (msg.done) end(msg.error, msg.issues, msg.attempt, msg.limit)
    else update(msg.id, msg.text, msg.partial)
  })
  port.postMessage({ token, kind, items, attempt })
  return {
    close() {
      ended = true
      port.disconnect()
    },
    control(control) {
      if (!ended) port.postMessage({ control })
    },
  }
}
