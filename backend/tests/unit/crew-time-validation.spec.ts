import { clockInSchema, clockOutSchema, locationPingSchema } from '../../src/modules/crew/crew.validation';

describe('time clock input checks', () => {
  it('accepts what the app sends', () => {
    expect(clockInSchema.safeParse({ body: {} }).success).toBe(true);
    expect(clockInSchema.safeParse({ body: { projectId: null, description: 'Call prep', billable: true, hourlyRate: 45 } }).success).toBe(true);
    expect(clockOutSchema.safeParse({ body: { pausedSeconds: 90 } }).success).toBe(true);
  });

  it.each([
    [clockInSchema, { hourlyRate: -5 }],
    [clockInSchema, { description: 'x'.repeat(2001) }],
    [clockInSchema, { projectId: { contains: '' } }],
    [clockOutSchema, { pausedSeconds: 'soon' }],
    [locationPingSchema, { timeEntryId: 't1', lat: 200, lng: 0 }],
    [locationPingSchema, { lat: 1, lng: 1 }],
  ])('refuses bad values (%#)', (schema, body) => {
    expect(schema.safeParse({ body }).success).toBe(false);
  });
});
