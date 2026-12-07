import { Layers3 } from 'lucide-react'
import { useState } from 'react'

import { cn } from '@/lib/utils'
import { DEFAULT_SITE_LOGO } from './portal'

type SiteLogoProps = { src: string; size: number; className?: string }

function LogoImage({ src, size, className }: SiteLogoProps) {
  const [url, setUrl] = useState<string | null>(src)
  if (!url) return <span aria-hidden="true" className={cn('grid shrink-0 place-items-center bg-accent text-accent-foreground', className)} style={{ width: size, height: size }}><Layers3 className="size-1/2" /></span>
  return <img src={url} alt="" width={size} height={size} referrerPolicy="no-referrer" className={cn('shrink-0 object-contain', className)} onError={() => setUrl(url === DEFAULT_SITE_LOGO ? null : DEFAULT_SITE_LOGO)} />
}

export function SiteLogo(props: SiteLogoProps) {
  return <LogoImage key={props.src} {...props} />
}
