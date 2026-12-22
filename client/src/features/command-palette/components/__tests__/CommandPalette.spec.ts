import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, type Ref } from 'vue'
import type { PaletteItem, PaletteSection, PaletteTab } from '../../composables/useCommandPaletteResults'
import CommandPalette from '../CommandPalette.vue'

const state = vi.hoisted(() => ({
  sections: null as unknown as Ref<PaletteSection[]>,
  query: null as unknown as Ref<string>,
  tab: null as unknown as Ref<PaletteTab>,
}))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn<() => Promise<void>>(), resolve: () => ({ href: '#' }) }) }))
vi.mock('@/features/library/components/BookUploadModal.vue', () => ({ default: { template: '<div />' } }))
vi.mock('../../composables/useCommandPalette', async () => {
  const { ref } = await import('vue')
  const isOpen = ref(true)
  return { useCommandPalette: () => ({ isOpen, openPalette: vi.fn<() => void>(), closePalette: vi.fn<() => void>() }) }
})
vi.mock('../../composables/useCommandPaletteResults', async () => {
  const { ref } = await import('vue')
  state.sections = ref([])
  return {
    useCommandPaletteResults: (query: Ref<string>, tab: Ref<PaletteTab>) => {
      state.query = query
      state.tab = tab
      return {
        sections: state.sections,
        tabs: ref([]),
        isSearching: ref(true),
        loading: ref(false),
        settled: ref(true),
        canSearchDock: ref(false),
        searchingDock: ref(false),
        dockFailed: ref(false),
        dockPage: ref(1),
        dockPageCount: ref(1),
        hasMoreBooks: ref(false),
        loadingMoreBooks: ref(false),
        loadMoreBooks: vi.fn<() => Promise<void>>(),
        clear: vi.fn<() => void>(),
      }
    },
  }
})

const place = (key: string): PaletteItem =>
  ({ kind: 'place', key, label: key, icon: 'BookOpen', meta: '', to: { name: key } }) as unknown as PaletteItem
const section = (id: string, keys: string[]) => ({ id, label: id, items: keys.map(place) }) as unknown as PaletteSection

describe('CommandPalette selection', () => {
  let wrapper: VueWrapper

  beforeEach(async () => {
    Element.prototype.scrollIntoView = vi.fn<() => void>()
    wrapper = mount(CommandPalette, {
      global: {
        stubs: {
          DialogRoot: { template: '<div><slot /></div>' },
          DialogPortal: { template: '<div><slot /></div>' },
          DialogOverlay: true,
          DialogContent: { template: '<div><slot /></div>' },
          DialogTitle: true,
          DialogDescription: true,
          AppIcon: true,
        },
      },
    })
    state.sections.value = [section('books', ['book']), section('authors', ['author'])]
    await nextTick()
  })
  afterEach(() => wrapper.unmount())

  const active = () => wrapper.get('[aria-selected="true"]').text()
  const lateResults = async () => {
    state.sections.value = [section('text', ['passage']), section('books', ['book']), section('authors', ['author'])]
    await nextTick()
  }

  it('stays on the row the reader picked when slower results arrive above it', async () => {
    await wrapper.get('input').trigger('keydown', { key: 'ArrowDown' })
    expect(active()).toContain('author')
    await lateResults()
    expect(active()).toContain('author')
  })

  it('stays on the first row until the reader picks one', async () => {
    expect(active()).toContain('book')
    await lateResults()
    expect(active()).toContain('passage')
  })

  it('starts from the first row again for a new query', async () => {
    await wrapper.get('input').trigger('keydown', { key: 'ArrowDown' })
    state.query.value = 'something else'
    await nextTick()
    expect(active()).toContain('book')
    await lateResults()
    expect(active()).toContain('passage')
  })
})
