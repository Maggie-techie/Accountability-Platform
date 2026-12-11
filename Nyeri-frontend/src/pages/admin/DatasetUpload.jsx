import { useState } from 'react'
import { UploadCloud, CheckCircle2, ChevronLeft, FileSpreadsheet, FileText } from 'lucide-react'
import { Card, Badge, Button, Alert } from '../../components/ui'
import APIService from '../../services/api'

const datasetTypes = [
  { value: 'constituencies', label: 'County Finance' },
  { value: 'allocations', label: 'NG-CDF Allocations' },
  { value: 'audit_findings', label: 'Audit Findings' },
  { value: 'departmental_spending', label: 'Departmental Spending' }
]

const suggestedFinancialYears = [
  '2018/19',
  '2019/20',
  '2020/21',
  '2021/22',
  '2022/23',
  '2023/24',
  '2024/25',
  '2025/26',
  '2026/27'
]

const COUNTY_NAME = 'Nyeri'
const COUNTY_CODE = '019'

export default function DatasetUpload() {
  const [step, setStep] = useState(0)
  const [fileName, setFileName] = useState('')
  const [fileObj, setFileObj] = useState(null)
  const [isPdf, setIsPdf] = useState(false)
  const [jobId, setJobId] = useState('')
  const [category, setCategory] = useState('')
  const [county, setCounty] = useState(COUNTY_NAME)
  const [fy, setFy] = useState('')
  const [previewData, setPreviewData] = useState(null)
  const [pdfPreviewItems, setPdfPreviewItems] = useState([])
  const [importResult, setImportResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [apiError, setApiError] = useState(null)
  const [datasetType, setDatasetType] = useState(null)

  const steps = ['Select dataset', 'Upload file', 'Category & scope', 'Preview', 'Confirm']

  function next() { setStep((s) => Math.min(s + 1, steps.length - 1)) }
  function back() { setStep((s) => Math.max(s - 1, 0)) }
  function reset() {
    setStep(0)
    setFileName('')
    setFileObj(null)
    setIsPdf(false)
    setJobId('')
    setCategory('')
    setCounty(COUNTY_NAME)
    setFy('')
    setPreviewData(null)
    setPdfPreviewItems([])
    setImportResult(null)
    setLoading(false)
    setApiError(null)
    setDatasetType(null)
  }

  const handleFileChange = (e) => {
    const file = e.target.files?.[0]
    setApiError(null)
    setPreviewData(null)
    setPdfPreviewItems([])
    setJobId('')

    if (!file) {
      setFileObj(null)
      setFileName('')
      setIsPdf(false)
      return
    }

    const lowerName = file.name.toLowerCase()
    const pdfFlag = lowerName.endsWith('.pdf')
    setFileObj(file)
    setFileName(file.name)
    setIsPdf(pdfFlag)

    if (lowerName.endsWith('.csv')) {
      const reader = new FileReader()
      reader.onload = (event) => {
        const text = String(event.target?.result || '')
        const lines = text.split('\n').filter(Boolean).slice(0, 5)
        setPreviewData(lines.map((line) => line.split(',')))
      }
      reader.readAsText(file)
    } else if (pdfFlag) {
      setPreviewData([
        ['Scope', 'Target Dataset', 'Status'],
        [`${COUNTY_NAME} (${COUNTY_CODE})`, category || datasetType || 'Selected Dataset', 'Ready for Nyeri PDF extraction']
      ])
    }
  }

  const loadPreviewAndAdvance = async () => {
    const cleanedFy = fy.trim()
    if (!fileObj || !datasetType) {
      setApiError('No file or dataset type selected')
      return
    }
    if (!cleanedFy) {
      setApiError('Please select or enter a financial year')
      return
    }

    setFy(cleanedFy)
    setLoading(true)
    setApiError(null)

    try {
      if (isPdf && typeof APIService.previewPdfDataset === 'function') {
        const result = await APIService.previewPdfDataset(fileObj, datasetType, {
          county: COUNTY_NAME,
          county_code: COUNTY_CODE,
          financial_year: cleanedFy
        })
        if (result.success) {
          setJobId(result.job_id || result.data?.job_id || '')
          setPdfPreviewItems(result.items || result.data?.items || [])
          if (result.preview || result.data?.preview) {
            setPreviewData(result.preview || result.data.preview)
          }
          setLoading(false)
          next()
          return
        }
        setApiError(result.error || 'PDF extraction preview failed')
        setLoading(false)
        return
      }

      if (!isPdf && typeof APIService.previewDataset === 'function') {
        const result = await APIService.previewDataset(fileObj, datasetType)
        if (result.success && result.data?.preview) {
          setPreviewData(result.data.preview)
        }
      }

      setLoading(false)
      next()
    } catch (err) {
      console.error('Error preparing preview:', err)
      setApiError(err.message || 'Failed to prepare preview')
      setLoading(false)
    }
  }

  const handleConfirm = async () => {
    const cleanedFy = fy.trim()
    if (!fileObj || !datasetType || !county || !cleanedFy) {
      setApiError('Please complete dataset, file, and scope details first')
      return
    }

    setLoading(true)
    setApiError(null)

    try {
      const result = await APIService.importDataset(fileObj, datasetType, county, cleanedFy, {
        county_code: COUNTY_CODE,
        source_type: isPdf ? 'pdf' : 'spreadsheet',
        job_id: jobId || undefined
      })
      if (result.success) {
        setImportResult(result)
      } else {
        setApiError(result.error || 'Import failed')
      }
      setLoading(false)
    } catch (err) {
      console.error('Error importing file:', err)
      setApiError(err.message || 'Failed to import file')
      setLoading(false)
    }
  }

  if (step === 0) {
    return (
      <div>
        <h1 className="text-2xl font-semibold mb-1">Dataset upload</h1>
        <p className="text-ink-muted mb-6">Import a new governance dataset into the platform.</p>

        <Card className="p-6 max-w-2xl">
          <StepBody title="What kind of dataset are you importing?">
            <div className="grid grid-cols-2 gap-3">
              {datasetTypes.map((type) => (
                <button
                  key={type.value}
                  onClick={() => { setDatasetType(type.value); setCategory(type.label); next() }}
                  className={`text-left rounded-md border border-line p-4 hover:border-forest-400 hover:bg-forest-50/40 text-sm font-medium ${category === type.label ? 'bg-forest-700 text-white' : ''}`}
                >
                  {type.label}
                </button>
              ))}
            </div>
          </StepBody>
        </Card>
      </div>
    )
  }

  if (step === 1) {
    return (
      <div>
        <h1 className="text-2xl font-semibold mb-1">Dataset upload</h1>
        <p className="text-ink-muted mb-6">Import a new governance dataset into the platform.</p>

        <Card className="p-6 max-w-2xl">
          <StepBody title={`Upload your ${category} file`}>
            <label className="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-line rounded-md py-10 cursor-pointer hover:border-forest-400">
              <UploadCloud size={28} className="text-ink-faint" />
              <span className="text-sm text-ink-muted">
                {fileName || 'Click to choose a CSV, Excel, or PDF file'}
              </span>
              <span className="text-xs text-ink-faint">
                Supports .csv, .xlsx, .xls, and CBIRR/OAG .pdf reports
              </span>
              <input type="file" accept=".csv,.xlsx,.xls,.pdf" className="hidden" onChange={handleFileChange} />
            </label>
            {apiError && <Alert tone="error" title="Upload error">{apiError}</Alert>}
            <StepNav back={back} next={next} nextDisabled={!fileName} />
          </StepBody>
        </Card>
      </div>
    )
  }

  if (step === 2) {
    return (
      <div>
        <h1 className="text-2xl font-semibold mb-1">Dataset upload</h1>
        <p className="text-ink-muted mb-6">Import a new governance dataset into the platform.</p>

        <Card className="p-6 max-w-2xl">
          <StepBody title="Category and scope">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-ink-muted mb-1.5">
                  County
                </label>
                <select
                  value={county}
                  onChange={(e) => setCounty(e.target.value)}
                  className="w-full rounded-md border border-line bg-white px-3 py-2 text-sm text-ink focus:outline-none focus:border-forest-500"
                >
                  <option value={COUNTY_NAME}>{COUNTY_NAME} ({COUNTY_CODE})</option>
                </select>
              </div>

              <div>
                <label htmlFor="financial-year-input" className="block text-xs font-medium text-ink-muted mb-1.5">
                  Financial year (select or type)
                </label>
                <input
                  id="financial-year-input"
                  type="text"
                  list="financial-year-options"
                  value={fy}
                  onChange={(e) => setFy(e.target.value)}
                  placeholder="e.g. 2021/22 or 2024/25"
                  className="w-full rounded-md border border-line bg-white px-3 py-2 text-sm text-ink focus:outline-none focus:border-forest-500"
                />
                <datalist id="financial-year-options">
                  {suggestedFinancialYears.map((year) => (
                    <option key={year} value={year} />
                  ))}
                </datalist>
              </div>
            </div>

            <p className="text-xs text-ink-muted mt-3">
              Pick a preset financial year from the dropdown or type any custom financial year. Ingestion is restricted to Nyeri County (Code: {COUNTY_CODE}) and its six constituencies.
            </p>
            {apiError && <Alert tone="error" title="Scope error">{apiError}</Alert>}
            <StepNav
              back={back}
              next={loadPreviewAndAdvance}
              nextDisabled={!fy.trim() || loading}
              nextLabel={loading ? 'Extracting...' : 'Continue'}
            />
          </StepBody>
        </Card>
      </div>
    )
  }

  if (step === 3) {
    return (
      <div>
        <h1 className="text-2xl font-semibold mb-1">Dataset upload</h1>
        <p className="text-ink-muted mb-6">Import a new governance dataset into the platform.</p>

        <Card className="p-6 max-w-2xl">
          <StepBody title="Preview data">
            <div className="flex items-center gap-2 text-sm text-ink-muted mb-3">
              {isPdf ? <FileText size={16} /> : <FileSpreadsheet size={16} />}
              {fileName} &middot; {category} &middot; FY {fy} &middot; {county} ({COUNTY_CODE})
            </div>

            {isPdf && pdfPreviewItems.length > 0 && (
              <div className="space-y-2 mb-4 max-h-64 overflow-y-auto">
                {pdfPreviewItems.map((item, idx) => (
                  <div key={idx} className="p-2.5 border border-line rounded text-xs">
                    <div className="font-medium text-ink">
                      {item.label || item.category || `Extracted Record ${idx + 1}`}
                    </div>
                    {item.source_ref && (
                      <div className="text-ink-faint mt-0.5">
                        Source: {item.source_ref.file_name || fileName} &middot; Page {item.source_ref.page ?? '?'}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {previewData ? (
              <div className="border border-line rounded overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-ink/5">
                    <tr>
                      {previewData[0]?.map((header, idx) => (
                        <th key={idx} className="p-2 text-left">{header}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {previewData.slice(1).map((row, rowIdx) => (
                      <tr key={rowIdx} className={`border-t border-line ${rowIdx % 2 === 1 ? 'bg-ink/5' : ''}`}>
                        {row.map((cell, cellIdx) => (
                          <td key={cellIdx} className="p-2 text-left">{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-ink-muted text-sm">
                {isPdf
                  ? 'PDF queued for Nyeri (019) extraction on import.'
                  : 'No preview available for this file format yet; you can proceed to import.'}
              </p>
            )}

            <StepNav back={back} next={next} nextDisabled={loading} nextLabel="Proceed to import" />
          </StepBody>
        </Card>
      </div>
    )
  }

  return (
    <div>
      <h1 className="text-2xl font-semibold mb-1">Dataset upload</h1>
      <p className="text-ink-muted mb-6">Import a new governance dataset into the platform.</p>

      <Card className="p-6 max-w-2xl">
        {importResult ? (
          <div className="text-center py-6">
            <CheckCircle2 size={36} className="mx-auto text-forest-600 mb-3" />
            <p className="font-serif font-semibold text-lg text-ink mb-1">
              {importResult.success ? 'Import successful' : 'Import failed'}
            </p>
            {!importResult.success && (
              <p className="text-sm text-ink-muted mb-4">{importResult.message || 'An error occurred during import'}</p>
            )}
            {importResult.success && (
              <p className="text-sm text-ink-muted mb-4">
                {importResult.recordsImported?.toLocaleString() || 0} records were added to MongoDB Atlas for {county} ({COUNTY_CODE}).
              </p>
            )}
            {importResult.success && (
              <Badge tone="good">Dataset: {category} &middot; FY {fy}</Badge>
            )}
          </div>
        ) : (
          <div className="text-center py-6 space-y-1">
            <p className="text-ink-muted font-medium">Ready to import dataset</p>
            <p className="text-sm">Category: {category}</p>
            <p className="text-sm">County: {county} ({COUNTY_CODE})</p>
            <p className="text-sm">Financial year: {fy}</p>
            <p className="text-sm">File: {fileName}</p>
            {jobId && <p className="text-xs text-ink-faint">Staging Job ID: {jobId}</p>}
            {apiError && <Alert tone="error" title="Import error">{apiError}</Alert>}
          </div>
        )}
        <div className="flex justify-between mt-6">
          <Button variant="ghost" onClick={back}>Back</Button>
          {!importResult && (
            <Button onClick={handleConfirm} disabled={loading}>
              {loading ? 'Importing...' : 'Confirm import'}
            </Button>
          )}
          {importResult && (
            <Button onClick={reset} variant="secondary">
              Import another dataset
            </Button>
          )}
        </div>
      </Card>
    </div>
  )
}

function StepBody({ title, children }) {
  return (
    <div>
      <h3 className="font-serif font-semibold text-lg mb-4">{title}</h3>
      {children}
    </div>
  )
}

function StepNav({ back, next, nextDisabled, nextLabel = 'Continue' }) {
  return (
    <div className="flex justify-between mt-6 pt-4 border-t border-line">
      <Button variant="ghost" onClick={back}><ChevronLeft size={15} /> Back</Button>
      <Button onClick={next} disabled={nextDisabled}>{nextLabel}</Button>
    </div>
  )
}
