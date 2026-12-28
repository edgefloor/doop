import { forma } from './starters/forma'
import { pulse } from './starters/pulse'
import { fieldwork } from './starters/fieldwork'

export interface StarterDesign {
  title: string
  label: 'home.eventSite' | 'home.analytics' | 'home.journal'
  html: string
}

type Ink = [original: string, lagoon: string, dusk: string]

/** The first two inks identify the palette in Home. Swap literal colours in the
 * local sources, including SVG fills and stops, so the exact preview becomes
 * the frame and every colour remains editable without a filter or script. */
function editions(design: StarterDesign, inks: [Ink, Ink, ...Ink[]]) {
  function palette(label: 'home.original' | 'home.lagoon' | 'home.dusk', column: 0 | 1 | 2) {
    const replacements = new Map(inks.map((row) => [row[0], row[column]]))
    return {
      label,
      colors: [inks[0][column], inks[1][column]],
      design: { ...design, html: design.html.replace(/#[0-9a-f]{6}\b/g, (hex) => replacements.get(hex) ?? hex) },
    }
  }
  return [palette('home.original', 0), palette('home.lagoon', 1), palette('home.dusk', 2)] as const
}

export const starterDesigns = [
  editions({ title: 'Forma', label: 'home.eventSite', html: forma }, [
    ['#ff933b', '#8dfd75', '#ffbbdd'],
    ['#a959fc', '#2692fa', '#ff4a26'],
    ['#15141a', '#092e30', '#310f29'],
    ['#191627', '#08232c', '#290820'],
    ['#77767c', '#54817b', '#8d596e'],
    ['#e6fd89', '#8cffe3', '#ffb4db'],
    ['#f8ff95', '#fdffc6', '#fff4d8'],
    ['#ff4566', '#39e0ce', '#ff6d9a'],
    ['#5956f9', '#5547da', '#ffc841'],
    ['#8ffde3', '#ffa9e4', '#ff7995'],
  ]),
  editions({ title: 'Pulse', label: 'home.analytics', html: pulse }, [
    ['#4031fd', '#006e70', '#67359f'],
    ['#ffa8d6', '#72e1af', '#ff8266'],
    ['#2e25e8', '#006e70', '#67359f'],
    ['#ffacce', '#72e1af', '#ffa071'],
    ['#af0d4c', '#084e4d', '#842443'],
    ['#ff6b39', '#e5af28', '#ffc35c'],
    ['#ff5022', '#edaa00', '#e49b1d'],
    ['#e8ebff', '#dcefeb', '#f3e5f3'],
    ['#15152a', '#0d333c', '#331838'],
  ]),
  editions({ title: 'Fieldwork', label: 'home.journal', html: fieldwork }, [
    ['#fa5933', '#ff8441', '#ffeb99'],
    ['#28736c', '#2d5791', '#623b82'],
    ['#fff0ce', '#c6f4f3', '#ffb498'],
    ['#ffb571', '#c0d0f0', '#fd8075'],
    ['#df7850', '#8898db', '#c96282'],
    ['#609b88', '#487eb0', '#96558c'],
    ['#90b89b', '#9cc6ec', '#e786a1'],
    ['#113d3d', '#10355d', '#421e44'],
    ['#0c393a', '#112b52', '#271d47'],
    ['#7bc6ab', '#74e3da', '#f49196'],
    ['#126c69', '#136b8c', '#503883'],
    ['#175553', '#1d4d70', '#3e2d65'],
    ['#17605b', '#1c4c64', '#432d61'],
    ['#39978c', '#238eaf', '#ac6296'],
    ['#317662', '#317662', '#733d72'],
    ['#19524e', '#19524e', '#542e61'],
    ['#428a67', '#428a67', '#ac5679'],
    ['#75b6a0', '#75b6a0', '#efc7a6'],
  ]),
]
