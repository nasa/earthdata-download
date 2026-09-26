// @ts-nocheck

import { net } from 'electron'

import fetchLinks from '../fetchLinks'
import initializeDownload from '../initializeDownload'
import metricsLogger from '../metricsLogger'
import downloadStates from '../../../app/constants/downloadStates'

jest.mock('electron', () => ({ net: { fetch: jest.fn() } }))
jest.mock('../initializeDownload', () => ({
  __esModule: true,
  default: jest.fn()
}))

jest.mock('../metricsLogger', () => ({
  __esModule: true,
  default: jest.fn()
}))

const page = (links, options = {}) => ({
  json: async () => ({
    links,
    ...options
  })
})

const options = (getLinksUrl) => ({
  appWindow: { webContents: {} },
  database: {
    updateDownloadById: jest.fn(),
    addLinksByDownloadId: jest.fn()
  },
  downloadId: 'pagination-test',
  getLinksToken: 'Bearer synthetic-token',
  getLinksUrl
})

describe('fetchLinks pagination URLs', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    jest.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  test.each([
    'http://localhost:3000/granule_links',
    'http://localhost:3000/granule_links?',
    'http://localhost:3000/granule_links?id=42&tag=one&tag=two',
    'http://localhost:3000/granule_links#section',
    'http://localhost:3000/granule_links?id=42#section'
  ])('adds page numbers to the query of %s', async (getLinksUrl) => {
    const params = options(getLinksUrl)
    net.fetch
      .mockResolvedValueOnce(page(['https://example.com/one.nc']))
      .mockResolvedValueOnce(page(['https://example.com/two.nc'], { done: true }))

    await fetchLinks(params)

    expect(net.fetch).toHaveBeenCalledTimes(2)
    const original = new URL(getLinksUrl)
    net.fetch.mock.calls.forEach(([value, request], index) => {
      const url = new URL(value)
      expect(url.origin).toEqual(original.origin)
      expect(url.pathname).toEqual(original.pathname)
      expect(url.hash).toEqual(original.hash)
      expect(url.searchParams.getAll('pageNum')).toEqual([String(index + 1)])
      expect(url.searchParams.has('cursor')).toBe(false)
      original.searchParams.forEach((unused, key) => {
        expect(url.searchParams.getAll(key)).toEqual(original.searchParams.getAll(key))
      })

      expect(request).toEqual({
        method: 'GET',
        headers: { Authorization: params.getLinksToken }
      })
    })

    expect(params.getLinksUrl).toEqual(getLinksUrl)
    expect(params.database.addLinksByDownloadId.mock.calls).toEqual([
      ['pagination-test', ['https://example.com/one.nc']],
      ['pagination-test', ['https://example.com/two.nc']]
    ])

    expect(initializeDownload).toHaveBeenCalledTimes(1)
    expect(params.database.updateDownloadById).toHaveBeenLastCalledWith('pagination-test', {
      invalidLinks: 0,
      loadingMoreFiles: false
    })
  })

  test.each(['a+b/==', 'a&injected=yes', 'before#after', 'a b', '%2B%26', 'café/資料', '0'])('preserves the cursor value %s through URL decoding', async (cursor) => {
    const params = options('http://localhost:3000/granule_links?id=42&tag=a&tag=b')
    net.fetch
      .mockResolvedValueOnce(page(['https://example.com/one.nc'], { cursor }))
      .mockResolvedValueOnce(page(['https://example.com/two.nc'], { done: true }))

    await fetchLinks(params)
    expect(net.fetch).toHaveBeenCalledTimes(2)
    const nextUrl = new URL(net.fetch.mock.calls[1][0])
    expect(nextUrl.searchParams.getAll('cursor')).toEqual([cursor])
    expect(nextUrl.searchParams.getAll('tag')).toEqual(['a', 'b'])
    expect(nextUrl.searchParams.get('id')).toEqual('42')
    expect(nextUrl.searchParams.has('pageNum')).toBe(false)
    expect(nextUrl.searchParams.has('injected')).toBe(false)
    expect(nextUrl.hash).toEqual('')
  })

  test('replaces stale pagination parameters and returns to numbered pages', async () => {
    const params = options('http://localhost:3000/granule_links?id=42&pageNum=9&cursor=stale&pageNum=10')
    net.fetch
      .mockResolvedValueOnce(page(['https://example.com/one.nc'], { cursor: 'new+cursor' }))
      .mockResolvedValueOnce(page(['https://example.com/two.nc'], { cursor: null }))
      .mockResolvedValueOnce(page([], { done: true }))

    await fetchLinks(params)
    const urls = net.fetch.mock.calls.map(([value]) => new URL(value))
    expect(urls).toHaveLength(3)
    expect(urls.map((url) => url.searchParams.getAll('pageNum'))).toEqual([['1'], [], ['3']])
    expect(urls.map((url) => url.searchParams.getAll('cursor'))).toEqual([[], ['new+cursor'], []])
    expect(urls.map((url) => url.searchParams.get('id'))).toEqual(['42', '42', '42'])
  })

  test('preserves empty-cursor fallback and unauthenticated requests', async () => {
    const params = options('http://localhost:3000/granule_links')
    params.getLinksToken = undefined
    net.fetch
      .mockResolvedValueOnce(page(['https://example.com/one.nc'], { cursor: '' }))
      .mockResolvedValueOnce(page([], { done: true }))

    await fetchLinks(params)
    expect(new URL(net.fetch.mock.calls[1][0]).searchParams.get('pageNum')).toEqual('2')
    expect(net.fetch.mock.calls[1][1]).toEqual({
      method: 'GET',
      headers: {}
    })
  })

  test('retains the existing network-error handling', async () => {
    const params = options('http://localhost:3000/granule_links')
    net.fetch.mockRejectedValueOnce(new Error('synthetic request failure'))
    await fetchLinks(params)
    expect(params.database.updateDownloadById).toHaveBeenLastCalledWith('pagination-test', {
      loadingMoreFiles: false,
      state: downloadStates.errorFetchingLinks,
      errors: '{}'
    })

    expect(metricsLogger).toHaveBeenCalledTimes(1)
    expect(initializeDownload).not.toHaveBeenCalled()
  })
})
