import { useMemo, useState, useEffect, useCallback, useRef } from 'react'
import { FileText, Download, Eye, AlertCircle, X } from 'lucide-react'
import { Card, Button, Toast } from '../components/ui'
import { SearchBar, Select, FilterBar } from '../components/Filters'
import { Breadcrumbs, Pagination, usePagination } from '../components/DataDisplay'
import APIService from '../services/api'
import { useSharedAsyncData } from '../hooks/useAsyncData.jsx'

export default function Reports() {
  const [q, setQ] = useState('')
  const [category, setCategory] = useState('')
  const [fy, setFy] = useState('')
  const [toast, setToast] = useState(null)
  const [previewUrl, setPreviewUrl] = useState(null)
  const [previewTitle, setPreviewTitle] = useState('')
  const [previewReport, setPreviewReport] = useState(null)

  const previewUrlRef = useRef(null)
  previewUrlRef.current = previewUrl

  // Fetch reports from backend with persistent caching
  const { data: reportsData, isLoading: loading, error } = useSharedAsyncData(
    'reports-list',
    async () => {
      const response = await fetch(`${APIService.baseURL}/reports/`)
      if (!response.ok) {
        console.warn('Failed to fetch reports from API:', response.status)
        throw new Error('Failed to load reports')
      }
      const data = await response.json()
      return Array.isArray(data) ? data : (data.reports || data.data || [])
    },
    { cacheTime: 10 * 60 * 1000 }
  )
  const reportsList = reportsData || []

  const filtered = useMemo(() => reportsList.filter((r) =>
    (!q || r.title?.toLowerCase().includes(q.toLowerCase())) &&
    (!category || r.category === category) &&
    (!fy || r.financialYear === fy)
  ), [q, category, fy, reportsList])

  const { page, setPage, totalPages, pageItems } = usePagination(filtered, 6)

  const revokeUrl = useCallback((url) => {
    if (url && url.startsWith('blob:')) {
      window.URL.revokeObjectURL(url)
    }
  }, [])

  const closePreview = useCallback(() => {
    setPreviewUrl((currentUrl) => {
      revokeUrl(currentUrl)
      return null
    })
    setPreviewTitle('')
    setPreviewReport(null)
  }, [revokeUrl])

  useEffect(() => {
    return () => {
      revokeUrl(previewUrlRef.current)
    }
  }, [revokeUrl])

  const fetchBlobFromEndpoint = async (path, fallbackErrorMessage) => {
    const response = await fetch(`${APIService.baseURL}${path}`)
    if (!response.ok) {
      const err = await response.json().catch(() => ({}))
      throw new Error(err.error || err.details || fallbackErrorMessage)
    }
    return await response.blob()
  }

  const fetchReportBlob = async (report) => {
    switch (report.reportType) {
      case 'governor': {
        const governorName = report.reportParams?.governor_name
        if (!governorName) throw new Error('Governor name not specified')
        return await APIService.downloadGovernorPDFReport(governorName)
      }
      case 'constituency': {
        const constituencySlug = report.reportParams?.constituency_slug
        if (!constituencySlug) throw new Error('Constituency slug not specified')
        return await APIService.downloadConstituencyPDFReport(constituencySlug)
      }
      case 'county': {
        return await APIService.downloadCountyPDFReport()
      }
      case 'audit_findings': {
        return await fetchBlobFromEndpoint('/reports/audit/findings', 'Failed to generate audit report')
      }
      case 'financial_summary': {
        return await fetchBlobFromEndpoint('/reports/financial/summary', 'Failed to generate financial report')
      }
      default:
        throw new Error(`Unknown report type: ${report.reportType}`)
    }
  }

  const getReportFilename = (report) => {
    switch (report.reportType) {
      case 'governor': {
        const governorName = report.reportParams?.governor_name || 'governor'
        return `${governorName.replace(/\s+/g, '_')}_accountability_report.pdf`
      }
      case 'constituency': {
        const constituencySlug = report.reportParams?.constituency_slug || 'constituency'
        return `${constituencySlug}_accountability_report.pdf`
      }
      case 'county':
        return 'nyeri_county_aggregated_accountability_report.pdf'
      case 'audit_findings':
        return 'nyeri_county_audit_findings_report.pdf'
      case 'financial_summary':
        return 'nyeri_county_financial_summary_report.pdf'
      default:
        return 'accountability_report.pdf'
    }
  }

  // Download report based on its type
  const handleDownload = async (report) => {
    let url = null
    try {
      setToast({ type: 'info', message: `Generating ${report.title}...` })

      const blob = await fetchReportBlob(report)
      const filename = getReportFilename(report)

      url = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)

      setToast({ type: 'success', message: `${report.title} downloaded successfully!` })
    } catch (err) {
      console.error('Error downloading report:', err)
      setToast({ type: 'error', message: err.message || 'Failed to download report' })
    } finally {
      revokeUrl(url)
    }
  }

  // Preview report inside the same browser tab/window
  const handleView = async (report) => {
    try {
      setToast({ type: 'info', message: `Loading preview for ${report.title}...` })

      const blob = await fetchReportBlob(report)
      const pdfBlob = blob.type === 'application/pdf'
        ? blob
        : new Blob([blob], { type: 'application/pdf' })

      const nextUrl = window.URL.createObjectURL(pdfBlob)
      revokeUrl(previewUrlRef.current)

      setPreviewTitle(report.title)
      setPreviewReport(report)
      setPreviewUrl(nextUrl)
    } catch (err) {
      console.error('Error previewing report:', err)
      setToast({ type: 'error', message: err.message || 'Failed to preview report' })
    }
  }

  const errorMessage = error ? (error.message || String(error)) : ''

  return (
    <div className="max-w-content mx-auto px-4 sm:px-6 py-8">
      <Breadcrumbs items={[{ label: 'Reports' }]} />
      <h1 className="text-3xl font-semibold mb-1">Report library</h1>
      <p className="text-ink-muted mb-6 max-w-2xl">Accountability, budget, NG-CDF and audit reports, ready to view or download.</p>

      {loading && (
        <div className="text-center py-8 text-ink-muted">
          Loading reports...
        </div>
      )}

      {errorMessage && !loading && (
        <div className="text-center py-8">
          <AlertCircle className="mx-auto h-12 w-12 text-clay-500 mb-4" />
          <p className="text-ink-danger mb-4">{errorMessage}</p>
          <button onClick={() => window.location.reload()} className="btn btn-outline">
            Try again
          </button>
        </div>
      )}

      {!loading && !errorMessage && (
        <>
          <div className="mb-4"><SearchBar value={q} onChange={setQ} placeholder="Search reports" /></div>
          <FilterBar>
            <Select label="Report type" value={category} onChange={setCategory} options={[...new Set(reportsList.map((r) => r.category).filter(Boolean))]} />
            <Select label="Financial year" value={fy} onChange={setFy} options={[...new Set(reportsList.map((r) => r.financialYear).filter(Boolean))]} />
          </FilterBar>

          {filtered.length === 0 ? (
            <div className="text-center py-8 text-ink-muted">
              No reports match your filters.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-6">
                {pageItems.map((r) => (
                  <Card key={r.id} className="p-5 flex gap-4">
                    <div className="h-11 w-11 rounded bg-forest-50 text-forest-700 flex items-center justify-center shrink-0">
                      <FileText size={20} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-ink leading-snug">{r.title}</p>
                      <p className="text-xs text-ink-faint mt-1">{r.category} &middot; {r.entity} &middot; FY {r.financialYear}</p>
                      <p className="text-xs text-ink-faint">Published {r.datePublished}</p>
                      <div className="flex gap-3 mt-3">
                        <Button size="sm" variant="ghost" onClick={() => handleView(r)}>
                          <Eye size={14} /> View
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => handleDownload(r)}>
                          <Download size={14} /> Download
                        </Button>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
              <Pagination page={page} totalPages={totalPages} onChange={setPage} />
            </>
          )}
        </>
      )}

      {previewUrl && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg w-full max-w-5xl h-[85vh] flex flex-col overflow-hidden shadow-xl">
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b">
              <h2 className="font-medium text-base text-ink truncate">{previewTitle}</h2>
              <div className="flex items-center gap-2 shrink-0">
                {previewReport && (
                  <Button size="sm" variant="secondary" onClick={() => handleDownload(previewReport)}>
                    <Download size={14} /> Download
                  </Button>
                )}
                <button
                  type="button"
                  onClick={closePreview}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-sm rounded border border-gray-300 text-ink hover:bg-gray-100"
                >
                  <X size={14} /> Close
                </button>
              </div>
            </div>
            <iframe
              src={previewUrl}
              title={previewTitle}
              className="w-full flex-1 border-0"
            />
          </div>
        </div>
      )}

      {toast && (
        <Toast
          type={toast.type}
          message={toast.message}
          onClose={() => setToast(null)}
          duration={5000}
        />
      )}
    </div>
  )
}