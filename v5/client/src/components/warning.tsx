import styles from './warning.module.css'

/**
 * Text warning of what it follows, after a space, such as a value that has no effect: amber, after
 * a ⚠ that assistive technology skips, the text saying it all.
 */
export function Warning({ children }: { children: string }) {
  return (
    <>
      {' '}
      <span className={styles.warning}>
        <span className={styles.mark} aria-hidden="true">
          ⚠{' '}
        </span>
        {children}
      </span>
    </>
  )
}
