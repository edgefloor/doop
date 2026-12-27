/** Tondo's Dough mark. The compact form is used in the editor and collapsed rail. */
export function Logo({ className = 'size-[30px]' }: { className?: string }) {
  return (
    <svg className={className} aria-hidden="true" viewBox="0 0 124 124" fill="currentColor" fillRule="evenodd">
      <g transform="translate(2 2)">
        <path d="M0 61C0 25 26 0 61 0C97 0 120 26 120 60C120 96 95 120 60 120C23 120 0 96 0 61ZM39 39C28 44 29 55 35 68C43 84 51 91 60 91C69 91 78 80 84 64C89 50 85 41 74 38C65 35 48 35 39 39Z" />
      </g>
    </svg>
  )
}

export function Dough({ className }: { className?: string }) {
  return (
    <svg className={className} aria-hidden="true" viewBox="0 0 530 141" fill="currentColor" fillRule="evenodd">
      <g transform="translate(4 4)">
        <path d="M18 34C20 14 26 6 43 6C61 6 63 17 60 34L72 33C85 32 88 40 85 53C83 65 76 67 57 66C53 91 58 98 68 98C80 98 84 88 86 76C90 50 110 32 140 32C172 32 192 54 192 82C192 113 170 133 139 133C121 133 106 127 96 115C86 127 72 133 54 133C21 133 8 111 14 66C3 66 -1 60 1 49C3 38 7 34 18 34ZM126 69C119 72 119 79 123 88C128 99 133 103 139 103C145 103 151 96 155 85C158 76 156 70 148 68C142 66 132 66 126 69Z" />
        <g transform="translate(195 0)">
          <path d="M3 78C3 61 -2 54 1 45C4 36 13 32 23 32C33 32 39 38 40 48C47 37 57 32 71 32C93 32 103 47 102 73C101 93 105 102 104 115C103 127 96 133 83 133C67 133 62 126 62 111L62 85C62 72 59 67 52 67C44 67 41 74 41 87L42 112C42 127 36 133 21 133C7 133 0 127 0 114C0 103 3 93 3 78Z" />
        </g>
        <g transform="translate(305 0)">
          <path d="M64 44C64 28 54 22 54 13C54 5 62 0 76 0C95 0 105 10 105 31C105 46 101 69 101 86C101 103 107 109 107 117C107 127 99 133 86 133C76 133 70 130 66 121C60 129 51 133 39 133C16 133 0 112 0 83C0 52 18 32 42 32C51 32 59 36 64 44ZM37 82C37 94 43 102 52 102C61 102 66 94 66 83C66 72 60 63 51 63C42 63 37 71 37 82Z" />
        </g>
        <g transform="translate(416 0)">
          <path d="M0 83C0 53 22 32 54 32C86 32 106 54 106 82C106 113 84 133 53 133C21 133 0 113 0 83ZM40 69C33 72 33 79 37 88C42 99 47 103 53 103C59 103 65 96 69 85C72 76 70 70 62 68C56 66 46 66 40 69Z" />
        </g>
      </g>
    </svg>
  )
}

export function TondoMark({
  size = 13,
  color,
  animated = false,
  className = 'mr-px inline-block align-[-2px]',
}: {
  size?: number | 'fill'
  color?: string
  animated?: boolean
  className?: string
}) {
  const dimension = size === 'fill' ? '100%' : size
  return (
    <span aria-hidden className={className} style={{ width: dimension, height: dimension, color }}>
      <Logo className={animated ? 'size-full motion-safe:animate-pulse' : 'size-full'} />
    </span>
  )
}
