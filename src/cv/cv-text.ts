import type { CvDocument } from '../tex/cv-document.js'

const plain = (value: string) => value.replace(/\*\*/g, '')

/** A CV document as plain text, in the order it prints: header, summary, skills, jobs, education, languages. */
export function cvText(document: CvDocument): string {
    const parts = [
        `${document.name} · ${document.headline}`,
        document.stack,
        [
            'SUMMARY',
            ...document.summary.map(plain),
        ].join('\n'),
        [
            'SKILLS',
            ...document.skills.map(row => `${row.label}: ${row.items.join(', ')}`),
        ].join('\n'),
        [
            'EXPERIENCE',
            ...document.jobs.map(job =>
                [
                    `${job.title} | ${job.company} | ${job.dates}`,
                    ...job.bullets.map(bullet => `- ${plain(bullet.text)}`),
                ].join('\n'),
            ),
        ].join('\n\n'),
        document.education.length
            ? [
                  'EDUCATION',
                  ...document.education.map(item => `${item.degree} · ${item.school}`),
              ].join('\n')
            : '',
        document.languages.length
            ? `LANGUAGES\n${document.languages.map(item => `${item.name}: ${item.level}`).join(' · ')}`
            : '',
    ]
    return `${parts.filter(Boolean).join('\n\n')}\n`
}
