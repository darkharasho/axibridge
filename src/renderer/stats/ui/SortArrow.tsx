import { ArrowDown, ArrowUp } from 'lucide-react';

/** Direction mark for a sorted table column. Decorative: the header's aria-sort carries the meaning. */
export function SortArrow({ desc, className = '' }: { desc: boolean; className?: string }) {
    const Icon = desc ? ArrowDown : ArrowUp;
    return <Icon aria-hidden="true" className={`inline-block w-3 h-3 shrink-0 align-[-2px] ml-1 ${className}`.trim()} />;
}
