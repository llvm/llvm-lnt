import {
  Button,
  Header,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  type Selection,
} from 'react-aria-components'
import { Popover } from '../../components/popover'
import {
  OPTIONAL_KEYS,
  offeredKeys,
  optionalLabel,
  statisticsOver,
  type OptionalKey,
} from './columns'
import type { ReplicateKind } from './comparison'
import shared from '../../components/dropdown.module.css'
import styles from './compare.module.css'

interface Props {
  /** The optional columns chosen, those the metric does not offer included. */
  chosen: readonly OptionalKey[]
  /** Whether the comparison is exact, which offers neither the CI nor the P-value. */
  exact: boolean
  /** What the comparison's replicates are, which the CI and the P-value come from. */
  replicates: ReplicateKind
  onChange(chosen: OptionalKey[]): void
}

/**
 * The Columns menu (CP2 "Optional columns"): a checkbox per optional statistic the metric offers,
 * which adds its columns to the table, below a line saying what they are computed over. The menu
 * stays open while they are checked and unchecked. The columns chosen that the metric does not
 * offer stay chosen (CP7).
 */
export function ColumnsMenu({ chosen, exact, replicates, onChange }: Props) {
  const offered = offeredKeys(exact)
  return (
    <MenuTrigger>
      <Button>
        Columns <span aria-hidden="true">▾</span>
      </Button>
      <Popover className={shared.popover} placement="bottom end">
        <Menu
          className={shared.list}
          selectionMode="multiple"
          selectedKeys={chosen}
          shouldCloseOnSelect={false}
          onSelectionChange={(selection: Selection) =>
            onChange(
              OPTIONAL_KEYS.filter((key) =>
                offered.includes(key)
                  ? selection === 'all' || selection.has(key)
                  : chosen.includes(key),
              ),
            )
          }
        >
          <MenuSection>
            <Header className={styles.menuNote}>{statisticsOver(exact, replicates)}</Header>
            {offered.map((key) => (
              <MenuItem key={key} id={key} textValue={optionalLabel(key)} className={shared.option}>
                {({ isSelected }) => (
                  <>
                    <span aria-hidden="true" className={styles.menuCheck}>
                      {isSelected ? '✓' : ''}
                    </span>
                    {optionalLabel(key)}
                  </>
                )}
              </MenuItem>
            ))}
          </MenuSection>
        </Menu>
      </Popover>
    </MenuTrigger>
  )
}
