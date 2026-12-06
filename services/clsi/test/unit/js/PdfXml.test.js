import { describe, expect, it } from 'vitest'
import { parsePdfXml } from '../../../app/js/PdfXml.js'

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<pdf2xml producer="poppler" version="22.12.0">
<page number="1" position="absolute" top="0" left="0" height="1188" width="918">
	<fontspec id="0" size="17" family="LMRoman12" color="#000000"/>
	<fontspec id="1" size="12" family="Carlito" color="#000000"/>
<text top="120" left="300" width="200" height="18" font="0"><b>Title &amp; more</b></text>
<text top="200" left="100" width="400" height="13" font="1">Body text</text>
<image top="300" left="80" width="500" height="200" src="out-1_1.png"/>
</page>
<page number="2" position="absolute" top="0" left="0" height="1188" width="918">
<text top="1100" left="100" width="30" height="10" font="1">1 A footnote</text>
</page>
</pdf2xml>`

describe('parsePdfXml', () => {
  it('extracts fonts and positioned spans per page', () => {
    const out = parsePdfXml(XML)
    expect(out.fonts['1']).toEqual({ family: 'Carlito', size: 12 })
    expect(out.pages).toHaveLength(2)
    expect(out.pages[0].spans[0]).toEqual({ top: 120, left: 300, width: 200, height: 18, font: '0', text: 'Title & more' })
    expect(out.pages[0].images).toEqual([{ top: 300, left: 80, width: 500, height: 200 }])
    expect(out.pages[1].spans[0].text).toBe('1 A footnote')
    expect(out.pages[1].height).toBe(1188)
  })
})
