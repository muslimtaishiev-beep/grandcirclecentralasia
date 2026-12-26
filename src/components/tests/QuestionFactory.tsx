import React from 'react';
import DOMPurify from 'dompurify';
import '../../pages/public/exam/exam.css';

interface Props {
  question: any;
  value: any;
  onChange: (val: any) => void;
  /** Варианты, которые ученик зачеркнул. Есть onStrike — рядом с вариантом появляется кнопка. */
  struck?: string[];
  onStrike?: (option: string) => void;
}

// Helper: parse matrix state into Record<rowKey, colVal>
function parseMatrixState(value: any, rows: any[]): Record<string, string> {
  const map: Record<string, string> = {};
  if (typeof value === 'string' && value.length > 0) {
    const pairs = value.split(',');
    pairs.forEach(pair => {
      const parts = pair.split('-');
      if (parts.length >= 2) {
        const rKey = parts[0].trim();
        const cVal = parts.slice(1).join('-').trim();
        map[rKey] = cVal;
      }
    });
  } else if (typeof value === 'object' && value !== null) {
    Object.assign(map, value);
  }
  return map;
}

// Helper: parse dropdown state into string[]
function parseDropdownState(value: any, dropdownItems: any[]): string[] {
  if (typeof value === 'string' && value.length > 0) {
    return value.split(',');
  }
  if (typeof value === 'object' && value !== null) {
    return dropdownItems.map(item => value[item.label] || value[item.id] || '');
  }
  return [];
}

// Helper: parse ordering / drag-and-drop state into string[]
function parseOrderingState(value: any, defaultItems: any[]): string[] {
  if (typeof value === 'string' && value.length > 0) {
    return value.split(',');
  }
  if (Array.isArray(value) && value.length > 0) {
    return value.map(i => typeof i === 'string' ? i : (i.text || i.label));
  }
  return (defaultItems || []).map(i => typeof i === 'string' ? i : (i.text || i.label));
}

function QuestionFactoryInner({ question, value, onChange, struck, onStrike }: Props) {
  if (!question) return null;

  const rawType = (question.type || 'multiple_choice').toString().toLowerCase().replace(/[^a-z0-9]/g, '');

  // «[gap]» — место пропуска в банке; ученик видит пустую черту.
  const promptText = String(question.text || question.prompt || question.content?.prompt || '').replace(/\[gap\]/gi, '______');
  const htmlPrompt = String(question.html || question.content?.html || '').replace(/\[gap\]/gi, '______');
  const instruction = question.instruction || question.content?.instruction;

  // Type Classifications
  const isMultipleChoice = rawType === 'multiplechoice';
  const isTextInput = rawType === 'textinput' || rawType === 'numberinput' || rawType === 'freetext';
  const isMatrix = rawType === 'matrixgrid' || rawType === 'logicmatrix' || rawType === 'matrix';
  const isOrdering = rawType === 'ordering' || rawType === 'draganddrop';
  const isDropdown = rawType === 'dropdownmultiple' || rawType === 'inlinedropdown' || rawType === 'dropdown';
  const isInlineInputs = rawType === 'inlineinputs';
  const isClickableText = rawType === 'clickabletext';
  const isTwoStep = rawType === 'twostep';

  return (
    <div className="qf ex-text p-5 md:p-7 rounded border border-[var(--ql)] space-y-5">
      
      {/* Question Prompt */}
      {htmlPrompt ? (
        <h3 
          className="text-[1.06em] font-medium leading-relaxed" 
          dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(htmlPrompt) }} 
        />
      ) : (
        <h3 className="text-[1.06em] font-medium leading-relaxed">
          {promptText}
        </h3>
      )}

      {/* Optional Instruction */}
      {instruction && (
        <p className="text-[0.85em] text-[var(--qm)]">
          {instruction}
        </p>
      )}

      {/* 1. MULTIPLE CHOICE */}
      {isMultipleChoice && (
        <div className="space-y-3 pt-2">
          {(question.options || question.content?.options || []).map((opt: string, idx: number) => {
            const isSelected = value === opt;
            const isStruck = !!struck?.includes(opt);
            const optionsHtml = question.optionsHtml || question.content?.optionsHtml || [];
            const optHtml = optionsHtml[idx] || opt;

            return (
              <div key={idx} className="flex items-stretch gap-2">
                <label className={`flex-1 min-w-0 flex items-center gap-3 p-3.5 border rounded cursor-pointer has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[var(--qa)] ${isSelected ? 'border-[var(--qa)] bg-[var(--qas)]' : 'border-[var(--ql)] hover:border-[var(--qa)]'}`}>
                  <input type="radio" name={`qf-${question.id || 'q'}`} className="sr-only" checked={isSelected} onChange={() => onChange(opt)} />
                  <span aria-hidden className={`w-6 h-6 rounded-full border grid place-items-center shrink-0 text-[13px] ${isSelected ? 'border-[var(--qa)] bg-[var(--qa)] text-[var(--qo)]' : 'border-[var(--qm)] text-[var(--qm)]'}`}>{'АБВГДЕЖЗИКЛМ'[idx] || idx + 1}</span>
                  <span className={`leading-snug min-w-0 break-words ${isStruck ? 'line-through opacity-50' : ''}`} dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(optHtml) }} />
                </label>
                {onStrike && (
                  <button type="button" onClick={() => onStrike(opt)} aria-pressed={isStruck} aria-label={isStruck ? 'Вернуть вариант' : 'Зачеркнуть вариант'} title={isStruck ? 'Вернуть' : 'Зачеркнуть'}
                    className="shrink-0 w-10 border border-[var(--ql)] rounded text-[var(--qm)] hover:border-[var(--qa)] cursor-pointer"><span className="line-through">{'АБВГДЕЖЗИКЛМ'[idx] || idx + 1}</span></button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 2. TEXT / NUMBER INPUT / FREE TEXT */}
      {isTextInput && (
        <div className="pt-2">
          <input autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
            type={rawType === 'numberinput' ? 'number' : 'text'}
            className="w-full border border-[var(--ql)] bg-[var(--qb)] text-[1em] py-2.5 px-3.5 rounded focus:outline-none focus:border-[var(--qa)]"
            placeholder="Ответ"
            value={value || ''}
            onChange={(e) => onChange(e.target.value)}
          />
        </div>
      )}

      {/* 3. LOGIC MATRIX GRID */}
      {isMatrix && (() => {
        const rows = question.matrixRows || question.rows || question.content?.rows || [];
        const cols = question.matrixCols || question.columns || question.content?.columns || [];
        const currentMap = parseMatrixState(value, rows);

        const handleCellClick = (rowLabel: string, colLabel: string) => {
          const newMap = { ...currentMap, [rowLabel]: colLabel };
          const formattedString = rows.map((r: any) => {
            const rLabel = typeof r === 'string' ? r : (r.label || r.name || r.id);
            const selectedCol = newMap[rLabel] || '';
            return selectedCol ? `${rLabel}-${selectedCol}` : '';
          }).filter(Boolean).join(',');

          onChange(formattedString);
        };

        return (
          <div className="overflow-x-auto pt-2">
            {/* Без жёсткой минимальной ширины: на телефоне таблица 3×3 должна
                помещаться целиком — прокрутку вбок ученик не замечает и не видит
                крайний столбец. Широкие таблицы по-прежнему прокручиваются. */}
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--ql)] bg-[var(--qs)]">
                  <th className="p-2 sm:p-3 text-[0.8em] font-medium text-[var(--qm)]"></th>
                  {cols.map((col: string, idx: number) => (
                    <th key={idx} className="p-1.5 sm:p-3 text-[0.8em] font-medium text-center break-words hyphens-auto align-bottom" lang="ru">
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--ql)]">
                {rows.map((row: any, rIdx: number) => {
                  const rowLabel = typeof row === 'string' ? row : (row.label || row.name || `Элемент ${rIdx + 1}`);
                  return (
                    <tr key={rIdx} className="hover:bg-[var(--qs)]">
                      <td className="p-2 sm:p-3 text-[0.92em] break-words">{rowLabel}</td>
                      {cols.map((col: string, cIdx: number) => {
                        const cellVal = currentMap[rowLabel] || '';
                        const isSelected = cellVal === col || (cellVal && col.startsWith(cellVal)) || (col && cellVal.startsWith(col));
                        return (
                          <td key={cIdx} className="p-1.5 sm:p-3 text-center align-middle">
                            <button
                              type="button"
                              onClick={() => handleCellClick(rowLabel, col)}
                              className={`w-7 h-7 sm:w-6 sm:h-6 rounded-full border-2 mx-auto flex items-center justify-center transition-all cursor-pointer ${
                                isSelected ? 'border-[var(--qa)] bg-[var(--qa)]' : 'border-[var(--qm)] hover:border-[var(--qa)]'
                              }`}
                            >
                              {isSelected && <div className="w-2 h-2 rounded-full bg-[var(--qo)]" />}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })()}

      {/* 4. DROPDOWN / INLINE DROPDOWN */}
      {isDropdown && (() => {
        const dropdownItems = question.dropdownItems || question.content?.dropdownItems || [];
        const inlineOptions = question.inlineOptions || question.options || question.content?.inlineOptions || [];

        if (dropdownItems.length > 0) {
          const selectedList = parseDropdownState(value, dropdownItems);

          const handleSelectChange = (idx: number, newVal: string) => {
            const newList = [...selectedList];
            while (newList.length < dropdownItems.length) newList.push('');
            newList[idx] = newVal;
            onChange(newList.join(','));
          };

          return (
            <div className="space-y-4 pt-2">
              {dropdownItems.map((item: any, idx: number) => {
                const itemVal = selectedList[idx] || '';
                return (
                  <div key={idx} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded border border-[var(--ql)]">
                    <span className="text-[0.95em]">{item.label}</span>
                    <select
                      value={itemVal}
                      onChange={(e) => handleSelectChange(idx, e.target.value)}
                      className="px-3 py-2 bg-[var(--qb)] border border-[var(--ql)] rounded text-[0.95em] focus:outline-none focus:border-[var(--qa)] cursor-pointer"
                    >
                      <option value="">Выберите</option>
                      {(item.options || []).map((opt: string, oIdx: number) => (
                        <option key={oIdx} value={opt}>{opt}</option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          );
        }

        if (inlineOptions.length > 0) {
          return (
            <div className="pt-2">
              <select
                value={value || ''}
                onChange={(e) => onChange(e.target.value)}
                className="w-full px-3 py-2.5 bg-[var(--qb)] border border-[var(--ql)] rounded text-[1em] focus:outline-none focus:border-[var(--qa)] cursor-pointer"
              >
                <option value="">Выберите</option>
                {inlineOptions.map((opt: string, idx: number) => (
                  <option key={idx} value={opt}>{opt}</option>
                ))}
              </select>
            </div>
          );
        }

        return null;
      })()}

      {/* 5. DRAG AND DROP / ORDERING */}
      {isOrdering && (() => {
        const defaultItems = question.dragItems || question.items || question.content?.items || [];
        const currentList = parseOrderingState(value, defaultItems);

        const moveItem = (fromIdx: number, toIdx: number) => {
          const updated = [...currentList];
          const [moved] = updated.splice(fromIdx, 1);
          updated.splice(toIdx, 0, moved);
          onChange(updated.join(','));
        };

        return (
          <div className="space-y-3 pt-2">
            <p className="text-[0.85em] text-[var(--qm)]">Расставьте по порядку:</p>
            {currentList.map((itemText: string, idx: number) => {
              return (
                <div key={idx} className="flex items-center justify-between p-3 border border-[var(--ql)] rounded text-[0.95em]">
                  <span>{idx + 1}. {itemText}</span>
                  <div className="flex items-center gap-2">
                    {idx > 0 && (
                      <button
                        type="button"
                        onClick={() => moveItem(idx, idx - 1)}
                        className="px-2.5 py-1 border border-[var(--ql)] rounded text-[0.85em] hover:border-[var(--qa)] cursor-pointer"
                      >
                        Выше
                      </button>
                    )}
                    {idx < currentList.length - 1 && (
                      <button
                        type="button"
                        onClick={() => moveItem(idx, idx + 1)}
                        className="px-2.5 py-1 border border-[var(--ql)] rounded text-[0.85em] hover:border-[var(--qa)] cursor-pointer"
                      >
                        Ниже
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        );
      })()}

      {/* 6. INLINE INPUTS (e.g. ru_9_q5 - filling in н or нн) */}
      {isInlineInputs && (() => {
        const segments = question.inlineSegments || question.content?.inlineSegments || [];
        let currentInputs: Record<string, string> = {};
        if (typeof value === 'string' && value.length > 0) {
          const parts = value.split(',').map(s => s.trim());
          let inputIdx = 0;
          segments.forEach((seg: any) => {
            if (seg.type === 'input') {
              currentInputs[seg.id || `input_${inputIdx}`] = parts[inputIdx] || '';
              inputIdx++;
            }
          });
        } else if (typeof value === 'object' && value !== null) {
          currentInputs = value;
        }

        const handleInputChange = (inputId: string, textVal: string) => {
          const updated = { ...currentInputs, [inputId]: textVal };
          const inputValues: string[] = [];
          segments.forEach((seg: any, idx: number) => {
            if (seg.type === 'input') {
              const k = seg.id || `input_${idx}`;
              inputValues.push(updated[k] || '');
            }
          });
          onChange(inputValues.join(', '));
        };

        return (
          <div className="pt-2">
            <div className="p-4 border border-[var(--ql)] rounded leading-relaxed text-[1em] flex flex-wrap items-center gap-y-3 gap-x-1.5">
              {segments.map((seg: any, idx: number) => {
                if (seg.type === 'text') {
                  return (
                    <span key={idx} className="whitespace-pre-line">
                      {seg.text}
                    </span>
                  );
                }
                if (seg.type === 'input') {
                  const inputId = seg.id || `input_${idx}`;
                  const val = currentInputs[inputId] || '';
                  return (
                    <input autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
                      key={idx}
                      type="text"
                      value={val}
                      onChange={(e) => handleInputChange(inputId, e.target.value)}
                      placeholder=""
                      className="w-28 px-2 py-1 bg-[var(--qb)] border border-[var(--ql)] focus:border-[var(--qa)] rounded text-center focus:outline-none"
                    />
                  );
                }
                return null;
              })}
            </div>
          </div>
        );
      })()}

      {/* 7. CLICKABLE TEXT / COMMA PLACEMENT (e.g. ru_9_q7) */}
      {isClickableText && (() => {
        const segments = question.clickableSegments || question.content?.clickableSegments || [];
        let selectedIds: string[] = [];
        if (typeof value === 'string' && value.length > 0) {
          selectedIds = value.split(',').map(s => s.trim()).filter(Boolean);
        } else if (Array.isArray(value)) {
          selectedIds = value.map(String);
        }

        const toggleSegment = (segId: string) => {
          let updated: string[];
          if (selectedIds.includes(segId)) {
            updated = selectedIds.filter(id => id !== segId);
          } else {
            updated = [...selectedIds, segId];
          }
          updated.sort((a, b) => {
            const numA = parseInt(a, 10);
            const numB = parseInt(b, 10);
            return (!isNaN(numA) && !isNaN(numB)) ? numA - numB : a.localeCompare(b);
          });
          onChange(updated.join(', '));
        };

        return (
          <div className="pt-2">
            <p className="text-[0.85em] text-[var(--qm)] mb-3">
              Нажмите на номер, чтобы поставить или убрать запятую:
            </p>
            <div className="p-4 border border-[var(--ql)] rounded leading-loose text-[1em] flex flex-wrap items-center gap-2">
              {segments.map((seg: any, idx: number) => {
                const segId = seg.id;
                if (!segId) {
                  return (
                    <span key={idx} className="">
                      {seg.text}
                    </span>
                  );
                }

                const isSelected = selectedIds.includes(String(segId));

                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => toggleSegment(String(segId))}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded text-[0.88em] cursor-pointer border ${
                      isSelected
                        ? 'border-[var(--qa)] bg-[var(--qa)] text-[var(--qo)]'
                        : 'border-[var(--ql)] hover:border-[var(--qa)]'
                    }`}
                  >
                    <span>({segId})</span>
                    {isSelected ? <span className="font-bold">,</span> : <span className="text-[var(--qm)] text-[0.85em]">запятая</span>}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* 8. TWO STEP: найти предложение с ошибкой и вписать исправление */}
      {isTwoStep && (
        <div className="space-y-3 pt-2">
          <ol className="space-y-2">
            {(question.options || question.content?.options || []).map((opt: string, idx: number) => (
              <li key={idx} className="p-3 border border-[var(--ql)] rounded text-[0.95em] leading-relaxed">{opt}</li>
            ))}
          </ol>
          {(question.step2Text || question.content?.step2Text) && (
            <p className="text-[0.95em]">{question.step2Text || question.content?.step2Text}</p>
          )}
          <input autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
            type="text"
            className="w-full border border-[var(--ql)] bg-[var(--qb)] text-[1em] py-2.5 px-3.5 rounded focus:outline-none focus:border-[var(--qa)]"
            placeholder="Ответ"
            value={value || ''}
            onChange={(e) => onChange(e.target.value)}
          />
        </div>
      )}

      {/* Fallback for unrecognized types */}
      {!isMultipleChoice && !isTextInput && !isMatrix && !isOrdering && !isDropdown && !isInlineInputs && !isClickableText && !isTwoStep && (
        <div className="p-4 rounded border border-[var(--ql)] text-[0.95em]">
          Вопрос типа <b>{question.type}</b>:
          <div className="mt-2">
            <input
              type="text"
              className="w-full border border-[var(--ql)] rounded p-3 bg-[var(--qb)] text-[1em]"
              placeholder="Ответ"
              value={value || ''}
              onChange={(e) => onChange(e.target.value)}
            />
          </div>
        </div>
      )}

    </div>
  );
}

/**
 * DOMPurify.sanitize строит DOM-дерево на каждый вызов — для вопроса с
 * четырьмя вариантами это пять построений на рендер. Мемоизация не даёт
 * повторять эту работу, пока сам вопрос и ответ не изменились.
 */
export default React.memo(QuestionFactoryInner);
