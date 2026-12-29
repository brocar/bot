import type { SVGProps } from 'react'

/** A desktop tower for enrolled worker machines. */
export function DesktopTower(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width='24'
      height='24'
      viewBox='0 0 24 24'
      fill='none'
      stroke='currentColor'
      strokeWidth='1.55'
      strokeLinecap='round'
      strokeLinejoin='round'
      xmlns='http://www.w3.org/2000/svg'
      aria-hidden='true'
      {...props}
    >
      <rect x='5' y='2' width='14' height='20' rx='2' />
      <path d='M9 6h6M9 10h6' />
      <circle cx='12' cy='17' r='1' />
    </svg>
  )
}
