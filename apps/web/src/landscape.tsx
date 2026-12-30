import { memo, useId } from 'react'

// A static panorama shared by pairing and the daily briefing. Theme colors
// come from the page so an appearance change needs no new asset or request.
export const Landscape = memo(function Landscape() {
  const id = useId()
  return (
    <svg
      className="landscape"
      viewBox="0 0 760 180"
      preserveAspectRatio="xMaxYMid slice"
      aria-hidden
    >
      <defs>
        <linearGradient id={id + 'sky'} x2="0" y2="1">
          <stop stopColor="light-dark(#e6efff,#1d2951)" />
          <stop offset=".65" stopColor="light-dark(#fff1dd,#584e70)" />
          <stop offset="1" stopColor="light-dark(#fff9ea,#39466a)" />
        </linearGradient>
        <linearGradient id={id + 'lake'} x2=".15" y2="1">
          <stop stopColor="light-dark(#fff2d7,#77769e)" />
          <stop offset="1" stopColor="light-dark(#a6c9f6,#334571)" />
        </linearGradient>
        <path
          id={id + 'pine'}
          d="m0 0 -3 10 1.8-.6-3 6.5 2.3-.6-4.6 8 3.1-.9-4.8 8.1 4.2-1.2-6.3 9 8.6-1.5-.2 5.6h3.1l-.2-5.6 9 1.5-6.7-9 4.8 1.7-5.4-9.1 3.4 1.5-4.6-8 2.3.8-3.1-6.6 1.8.5Z"
        />
        <g id={id + 'grove'}>
          {[
            0.45, 0.7, 0.52, 1, 0.76, 0.54, 0.58, 0.93, 0.47, 0.65, 0.34, 0.49, 0.76, 0.57, 0.94,
          ].map((scale, i) => (
            <use
              key={i}
              href={'#' + id + 'pine'}
              transform={`translate(${i * 6} ${-39 * scale}) scale(${scale})`}
            />
          ))}
        </g>
        <pattern id={id + 'ripple'} width="106" height="17" patternUnits="userSpaceOnUse">
          <path d="M1 4h20m3 0h8m24 8h36m-55 3h6M30 8h16m20-6h9" stroke="white" opacity=".54" />
        </pattern>
      </defs>
      <path fill={'url(#' + id + 'sky)'} d="M0 0h760v180H0z" />
      <circle cx="530" cy="74" r="46" fill="light-dark(#ffd7ab,#9593bb)" opacity=".28" />
      <circle cx="530" cy="74" r="31" fill="light-dark(#ff9a65,#fff1cc)" />
      <g fill="light-dark(#ffffff,#8d94bd)" opacity=".6">
        <path d="M303 46h148l-57-4-17-5-12 1-8-3-23 7zM562 52h173l-57-7-27-9-13 2-11-2-28 9zM440 82l91-1-31-3-9-4-10 3z" />
      </g>
      <path
        fill="light-dark(#c3cfe9,#525b89)"
        d="m0 124 201-43 70 8 24-7 42 13 29-5 49-23 10 3 30-9 32 20 15 4 30 12 33-21 7 1 46-32 21 13 25 2 25 14 71-30v105H0z"
      />
      <path
        fill="light-dark(#f7f4ec,#8992b4)"
        d="m618 45-17 22 11-8 11 9-5-12 31 15-10-13zm-163 16-25 19 24-10 11 7-4-8 18 7z"
      />
      <path
        fill="light-dark(#9ab2df,#475584)"
        d="m0 125 139-60 89 35 33-2 39 9 43-14 40 12 30 2 46 13 40-10 37 1 41-12 71-28 20 3 92-28v101H0z"
      />
      <path
        fill="light-dark(#7896cf,#374775)"
        d="m0 113 169-46 64 13 85 31 51 1 83 18 76-9 60-9 91-36 19 3 62-14v80H0z"
      />
      <path fill={'url(#' + id + 'lake)'} d="M0 130h760v50H0z" />
      <path fill={'url(#' + id + 'ripple)'} d="M0 130h760v50H0z" />
      <path
        fill="light-dark(#ffe3bc,#c4b8b8)"
        d="M480 130h91l-48 2 26 2-35 3 26 1-12 1-28-2 12-3zM492 142h49l-16 2zm12 7h25l-14 1z"
      />
      <g fill="light-dark(#4d71b2,#283964)">
        <path d="M0 62 258 97l60 8 63 18 45 4 40 6H0zM760 77l-85 21-78 29-42 8h205z" />
        <use href={'#' + id + 'grove'} transform="translate(304 107) rotate(15) scale(.65 .42)" />
        <use href={'#' + id + 'grove'} transform="translate(351 120) rotate(8) scale(.7 .34)" />
        <use href={'#' + id + 'grove'} transform="translate(595 129) skewY(-18) scale(1.2 .44)" />
      </g>
      <g fill="light-dark(#2f5292,#192948)">
        <path d="M760 81 694 107l-27 19-49 11-60 5 117 6 85-14zM0 107l264 9 80 27 58 6-176 3H0z" />
        <use href={'#' + id + 'grove'} transform="translate(626 137) skewY(-16) scale(.92 .49)" />
        <use href={'#' + id + 'grove'} transform="translate(671 126) skewY(-25) scale(1.32 1.1)" />
        <use href={'#' + id + 'grove'} transform="translate(221 113) skewY(16) scale(1.44 .81)" />
      </g>
      <g fill="light-dark(#1c396e,#111c35)">
        <path d="M760 119 666 148l-29 3-22 10-60 8-32 11h237z" />
        <use href={'#' + id + 'grove'} transform="translate(574 171) skewY(-10) scale(1 .54)" />
        <use href={'#' + id + 'grove'} transform="translate(647 158) skewY(-15) scale(1.5 1.45)" />
        <use href={'#' + id + 'pine'} transform="translate(725 35) scale(2.7)" />
        <use href={'#' + id + 'pine'} transform="translate(751 12) scale(3.2)" />
      </g>
      <path
        fill="none"
        stroke="light-dark(#3e578b,#f2e5dd)"
        strokeLinecap="round"
        d="M390 42q5-1 9 4 2-6 8-7m25-11q4 0 7 3 2-4 7-4m-22 16q3 0 5 2 2-3 5-3"
      />
    </svg>
  )
})
