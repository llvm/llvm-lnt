import { useParams } from 'react-router'
import { authedApi, unwrap, type Schemas } from '../../api/client'
import {
  deleteRegression,
  TEXT_LENGTH,
  useRegression,
  useRegressionMutation,
} from '../../api/regressions'
import { fullName, refOf, type Suite, type SuiteRef } from '../../api/suites'
import { useScopeGate } from '../../auth/scope'
import { CommitLink } from '../../components/commit-link'
import { CommitPicker, UNPICKED_COMMIT } from '../../components/commit-picker'
import { ErrorMessage, Loaded } from '../../components/feedback'
import { InfoBox, InfoRow } from '../../components/info-box'
import { InlineEdit } from '../../components/inline-edit'
import { LinkableText } from '../../components/linkable-text'
import { Markdown } from '../../components/markdown'
import { StateBadge } from '../../components/regression-state'
import { Select } from '../../components/select'
import { WithSchema } from '../../components/with-schema'
import { formatTimestamp, plural, regressionTitle, shortUuid, uuidPrefix } from '../../format'
import { REGRESSION_STATES, stateLabel } from '../../regression-states'
import { suiteTabPath } from '../test-suites/settings'
import { DetailActionRow } from './action-row'
import { AddIndicators } from './add-indicators'
import { RegressionIndicators } from './regression-indicators'
import { SuiteTrail } from './suite-trail'
import styles from './details.module.css'
import { useSuiteParams } from '../../suite-params'

type Regression = Schemas['RegressionDetail']

const STATE_OPTIONS = REGRESSION_STATES.map((state) => ({ value: state, label: stateLabel(state) }))

/** The Regression Detail page (DT4). */
export default function RegressionDetailPage() {
  const suite = useSuiteParams()
  const { uuid = '' } = useParams()
  // The regression the content fetches, once it has the suite's schema, so that the header follows
  // the title once an edit is saved.
  const title = useRegression(suite, uuid, { fetch: false }).data?.title
  return (
    <section>
      <SuiteTrail suite={suite} tab="regressions" />
      <h1>Regression: {title ?? shortUuid(uuid)}</h1>
      <WithSchema suite={suite}>
        {/* Keyed, so that nothing of a regression's page, an open editor say, stays on another's. */}
        {(schema) => (
          <RegressionContent
            key={`${fullName(suite)}/${uuid}`}
            schema={schema}
            uuid={uuid}
          />
        )}
      </WithSchema>
    </section>
  )
}

function RegressionContent({ schema, uuid }: { schema: Suite; uuid: string }) {
  const regression = useRegression(refOf(schema), uuid)
  return (
    <Loaded
      data={regression.data}
      error={regression.error}
      onRetry={() => void regression.refetch()}
    >
      {(data) => (
        <>
          <RegressionInfo schema={schema} regression={data} />
          <Actions suite={refOf(schema)} regression={data} />
          <Notes suite={refOf(schema)} regression={data} />
          <AddIndicators schema={schema} uuid={uuid} />
          <RegressionIndicators schema={schema} regression={data} />
        </>
      )}
    </Loaded>
  )
}

/** Change the regression `uuid` with `PATCH /regressions/{uuid}` (E8), which answers with it whole. */
function useUpdateRegression(suite: SuiteRef, uuid: string) {
  return useRegressionMutation(
    suite,
    uuid,
    (body: Schemas['RegressionUpdate']) =>
      unwrap(
        authedApi.PATCH('/api/projects/{project}/suites/{suite}/regressions/{uuid}', {
          params: { path: { ...suite, uuid } },
          body,
        }),
      ),
    (updated) => updated,
  )
}

/**
 * The regression's title, state, bug and commit, each of which a holder of `triage` scope can edit,
 * and when it was created (DT4).
 */
function RegressionInfo({ schema, regression }: { schema: Suite; regression: Regression }) {
  const triage = useScopeGate('triage', refOf(schema))
  const update = useUpdateRegression(refOf(schema), regression.uuid).mutateAsync
  return (
    <InfoBox label="Regression">
      <InfoRow label="Title">
        <InlineEdit
          label="Title"
          value={regression.title}
          gate={triage}
          maxLength={TEXT_LENGTH}
          onSave={(title) => update({ title })}
        />
      </InfoRow>
      <InfoRow label="State">
        <StateRow suite={refOf(schema)} regression={regression} />
      </InfoRow>
      <InfoRow label="Bug">
        <InlineEdit
          label="Bug"
          value={regression.bug}
          display={(bug) => <LinkableText text={bug} />}
          gate={triage}
          maxLength={TEXT_LENGTH}
          onSave={(bug) => update({ bug })}
        />
      </InfoRow>
      <InfoRow label="Commit">
        <InlineEdit
          label="Commit"
          value={regression.commit}
          display={(commit) => <CommitLink schema={schema} value={commit} />}
          gate={triage}
          // Any commit of the suite (AR15). The row says what it is, so the picker's label is for
          // assistive technology only.
          editor={({ label, text, setText, setPending, saving }) => (
            <CommitPicker
              label={label}
              hideLabel
              schema={schema}
              value={text === '' ? null : text}
              onChange={(value) => setText(value ?? '')}
              onPendingChange={setPending}
              isReadOnly={saving}
              placeholder="None"
            />
          )}
          pendingReason={UNPICKED_COMMIT}
          onSave={(commit) => update({ commit })}
        />
      </InfoRow>
      <InfoRow label="Created">{formatTimestamp(regression.created_at)}</InfoRow>
    </InfoBox>
  )
}

/** The regression's notes, rendered as Markdown, which a holder of `triage` scope edits (DT4). */
function Notes({ suite, regression }: { suite: SuiteRef; regression: Regression }) {
  const triage = useScopeGate('triage', suite)
  const update = useUpdateRegression(suite, regression.uuid).mutateAsync
  return (
    <section aria-label="Notes">
      <InlineEdit
        label="Notes"
        heading={<h2 className={styles.heading}>Notes</h2>}
        value={regression.notes}
        display={(notes) => <Markdown text={notes} />}
        gate={triage}
        multiline
        onSave={(notes) => update({ notes })}
      />
    </section>
  )
}

/**
 * The regression's state, with its badge, which a holder of `triage` scope changes by picking
 * another, saved at once (AR13).
 */
function StateRow({ suite, regression }: { suite: SuiteRef; regression: Regression }) {
  const triage = useScopeGate('triage', suite)
  const update = useUpdateRegression(suite, regression.uuid)
  return (
    <>
      <span className={styles.inline}>
        {/* The dropdown says the same, to assistive technology too. */}
        <span aria-hidden="true">
          <StateBadge state={regression.state} />
        </span>
        <Select
          label="State"
          hideLabel
          options={STATE_OPTIONS}
          value={regression.state}
          // Not optimistic: the dropdown shows the state the API holds. While a change is under
          // way, it cannot be opened, but is not disabled either, which would lose the focus.
          onChange={(state) => {
            if (!update.isPending) update.mutate({ state })
          }}
          listPicksOnly
          isPending={update.isPending}
          isDisabled={triage.disabled}
          title={triage.title}
        />
      </span>
      {update.isError && <ErrorMessage error={update.error} />}
    </>
  )
}

/** Delete regression, with its confirmation below it (DT4). */
function Actions({ suite, regression }: { suite: SuiteRef; regression: Regression }) {
  const { uuid } = regression
  return (
    <DetailActionRow
      deletion={{
        suite,
        label: 'Delete regression',
        scope: 'triage',
        expected: uuidPrefix(uuid),
        message: (
          <p>
            Delete the regression <strong>{regressionTitle(regression)}</strong> and its{' '}
            {plural(regression.indicators.length, 'indicator')}? This cannot be undone.
          </p>
        ),
        onDelete: () => deleteRegression(suite, uuid),
        leaveTo: suiteTabPath(suite, 'regressions'),
      }}
    />
  )
}
