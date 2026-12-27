import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export function TemplateSelect({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
  disabled?: boolean
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger aria-label={label} className="w-full max-md:h-10">
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-w-[min(440px,calc(100vw-24px))]">
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} className="[overflow-wrap:anywhere]">
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
