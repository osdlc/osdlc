// @vitest-environment jsdom
import { expect, test } from 'vitest'

import { isTextField } from '../src/index.ts'

test('on real elements: anything in an editor is text, except its non-editable parts', () => {
  document.body.innerHTML = `
    <div contenteditable="true">
      <b id="text"></b>
      <div contenteditable="false"><button id="widget"></button><input id="field"></div>
    </div>
    <div role="textbox" contenteditable="false"><b id="readonly"></b></div>
    <button id="button" role="combobox"></button>`
  const at = (id: string): EventTarget | null => document.getElementById(id)
  const ids = ['text', 'widget', 'field', 'readonly', 'button', 'missing']
  expect(ids.filter((id) => isTextField(at(id)))).toEqual(['text', 'field', 'readonly'])
})
