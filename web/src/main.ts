import { describeProof, Guard, proveEpoch } from '@dryfork/core'

const form = document.querySelector('form')!
const output = document.querySelector('pre')!
const button = document.querySelector('button')!

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const data = new FormData(form)
  const say = (text: string) => {
    output.textContent += `${text}\n`
  }
  output.textContent = ''
  button.disabled = true
  const guard = new Guard({ onWait: (s, why) => say(`waiting ${s} s: ${why}`) })
  try {
    const proof = await proveEpoch({
      netuid: Number(data.get('netuid')),
      block: Number(data.get('block')),
      guard,
      onStep: say,
    })
    say(`\n${describeProof(proof)}`)
  } catch (e) {
    say(`\nStopped: ${(e as Error).message}`)
  } finally {
    await guard.close()
    button.disabled = false
  }
})
